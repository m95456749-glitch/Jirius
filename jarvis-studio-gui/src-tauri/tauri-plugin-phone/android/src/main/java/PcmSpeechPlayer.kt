package com.jarvis.phone

import java.util.ArrayDeque

/** Minimal audio target so the queue/backpressure and completion logic can be JVM-tested. */
internal interface PcmAudioSink {
    fun play()
    fun write(bytes: ByteArray, offset: Int, length: Int): Int
    fun playbackHeadFrames(): Long
    fun stop()
    fun release()
}

/**
 * A bounded, back-pressured stream of signed 16-bit little-endian mono PCM frames.
 * The worker owns blocking AudioTrack writes; JS awaits each chunk acknowledgement so
 * network speed cannot grow an unbounded in-memory queue on the phone.
 */
internal class PcmSpeechPlayer(
    private val sink: PcmAudioSink,
    private val sampleRate: Int = SAMPLE_RATE,
    private val onComplete: (String?) -> Unit,
) {
    companion object {
        const val SAMPLE_RATE = 24_000
        const val DAC_PREROLL_MS = 260
        private const val MAX_QUEUED_BYTES = 512 * 1024
        private const val MAX_DRAIN_GRACE_MS = 10_000L
    }

    private data class Chunk(val bytes: ByteArray, val onWritten: (Boolean, String?) -> Unit)

    private val lock = Object()
    private val queue = ArrayDeque<Chunk>()
    @Volatile private var stopped = false
    private var accepting = true
    private var queuedBytes = 0
    private var writtenFrames = 0L
    private var preRollWritten = false
    /** Report a producer-side synthesis failure only after queued PCM has drained. */
    private var drainError: String? = null
    @Volatile private var worker: Thread? = null

    fun start(): Boolean {
        return try {
            sink.play()
            worker = Thread({ pump() }, "arvo-pcm-tts").apply {
                isDaemon = true
                start()
            }
            true
        } catch (_: Throwable) {
            try { sink.release() } catch (_: Throwable) { }
            false
        }
    }

    /** Enqueue one complete 16-bit frame buffer; callback fires when AudioTrack accepted it. */
    fun enqueue(bytes: ByteArray, onWritten: (Boolean, String?) -> Unit): Boolean {
        if (bytes.isEmpty() || bytes.size % 2 != 0) return false
        synchronized(lock) {
            if (stopped || !accepting || bytes.size > MAX_QUEUED_BYTES || queuedBytes + bytes.size > MAX_QUEUED_BYTES) {
                return false
            }
            queue.addLast(Chunk(bytes.copyOf(), onWritten))
            queuedBytes += bytes.size
            lock.notifyAll()
        }
        return true
    }

    /** Bounded look-ahead for native synthesis. Do not wait for each AudioTrack write:
     * the next sentence may synthesize while already queued PCM is being played. */
    @Throws(InterruptedException::class)
    fun enqueueBlocking(bytes: ByteArray, timeoutMs: Long = 30_000): Boolean {
        if (bytes.isEmpty() || bytes.size % 2 != 0 || bytes.size > MAX_QUEUED_BYTES) return false
        val deadline = System.nanoTime() + timeoutMs * 1_000_000L
        synchronized(lock) {
            while (!stopped && accepting && queuedBytes + bytes.size > MAX_QUEUED_BYTES) {
                val remaining = deadline - System.nanoTime()
                if (remaining <= 0) return false
                lock.wait(maxOf(1L, remaining / 1_000_000L))
            }
            if (stopped || !accepting) return false
            return enqueue(bytes) { _, _ -> }
        }
    }

    /** No more chunks will arrive; completion fires after the last frame is audible. */
    fun finish(error: String? = null): Boolean {
        synchronized(lock) {
            if (stopped || !accepting) return false
            drainError = error
            accepting = false
            lock.notifyAll()
        }
        return true
    }

    /** Wait for the AudioTrack owner thread to exit. Never call from that worker itself. */
    fun awaitStopped(timeoutMs: Long = 0L): Boolean {
        val current = worker ?: return true
        if (current === Thread.currentThread()) return false
        if (timeoutMs <= 0L) current.join() else current.join(timeoutMs)
        return !current.isAlive
    }

    /** Immediate, silent cancellation. Pending JS chunk acknowledgements are released as failures. */
    fun stop() {
        val pending = mutableListOf<Chunk>()
        synchronized(lock) {
            if (stopped) return
            stopped = true
            accepting = false
            while (queue.isNotEmpty()) pending += queue.removeFirst()
            queuedBytes = 0
            lock.notifyAll()
        }
        pending.forEach { safeWritten(it, false, "PCM playback was stopped.") }
        try { sink.stop() } catch (_: Throwable) { }
        worker?.interrupt()
    }

    private fun pump() {
        var failure: String? = null
        var current: Chunk? = null
        var currentCallbackDone = false
        try {
            while (true) {
                current = synchronized(lock) {
                    while (queue.isEmpty() && accepting && !stopped) lock.wait()
                    if (stopped) null
                    else if (queue.isEmpty() && !accepting) null
                    else queue.removeFirst()
                }
                if (stopped) return
                val chunk = current ?: break
                currentCallbackDone = false
                if (!preRollWritten) {
                    // Put zero PCM immediately before the first speech chunk, not at
                    // AudioTrack startup (network synthesis may take longer than 150 ms).
                    writeDacPreRoll()
                    preRollWritten = true
                }
                var offset = 0
                while (offset < chunk.bytes.size) {
                    if (stopped) {
                        safeWritten(chunk, false, "PCM playback was stopped.")
                        currentCallbackDone = true
                        current = null
                        return
                    }
                    val written = sink.write(chunk.bytes, offset, chunk.bytes.size - offset)
                    if (written <= 0 || written % 2 != 0) {
                        throw IllegalStateException("Android audio output rejected a PCM frame ($written).")
                    }
                    offset += written
                    writtenFrames += written / 2L
                }
                synchronized(lock) {
                    queuedBytes = (queuedBytes - chunk.bytes.size).coerceAtLeast(0)
                    lock.notifyAll()
                }
                safeWritten(chunk, true, null)
                currentCallbackDone = true
                current = null
            }

            if (failure == null) failure = synchronized(lock) { drainError }
            val durationMs = writtenFrames * 1_000L / sampleRate
            val deadline = System.nanoTime() + (durationMs + MAX_DRAIN_GRACE_MS) * 1_000_000L
            while (!stopped && sink.playbackHeadFrames() < writtenFrames) {
                if (System.nanoTime() >= deadline) {
                    throw IllegalStateException("Android audio playback did not drain in time.")
                }
                Thread.sleep(10L)
            }
        } catch (interrupted: InterruptedException) {
            if (!stopped) failure = "Android audio playback was interrupted."
            Thread.currentThread().interrupt()
        } catch (error: Throwable) {
            if (!stopped) failure = error.message ?: "Android audio playback failed."
            current?.let {
                safeWritten(it, false, failure ?: "Android audio playback failed.")
                currentCallbackDone = true
            }
        } finally {
            if (!currentCallbackDone) current?.let { safeWritten(it, false, "PCM playback was stopped.") }
            val pending = mutableListOf<Chunk>()
            synchronized(lock) {
                accepting = false
                while (queue.isNotEmpty()) pending += queue.removeFirst()
                queuedBytes = 0
                lock.notifyAll()
            }
            pending.forEach { safeWritten(it, false, failure ?: "PCM playback ended before this chunk was written.") }
            try { sink.release() } catch (_: Throwable) { }
            if (!stopped) {
                try { onComplete(failure) } catch (_: Throwable) { }
            }
        }
    }

    /** Write one 150 ms mono PCM16 zero buffer before the first audible chunk. */
    private fun writeDacPreRoll() {
        val silence = ByteArray(sampleRate * DAC_PREROLL_MS / 1_000 * 2)
        var offset = 0
        while (offset < silence.size) {
            if (stopped) throw InterruptedException("PCM playback stopped during DAC pre-roll.")
            val written = sink.write(silence, offset, silence.size - offset)
            if (written <= 0 || written % 2 != 0) {
                throw IllegalStateException("Android audio output rejected the DAC pre-roll ($written).")
            }
            offset += written
            writtenFrames += written / 2L
        }
    }

    private fun safeWritten(chunk: Chunk, ok: Boolean, error: String?) {
        try { chunk.onWritten(ok, error) } catch (_: Throwable) { }
    }
}
