package com.jarvis.phone

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/** One request-scoped AudioRecord capture. Never delegates to RecognitionService. */
internal class NativeAudioCapture(
    private val onFinished: (String, String, Boolean, ByteArray?) -> Unit,
    private val isMasked: () -> Boolean = { false },
) {
    private val lock = Any()
    private var requestId = ""
    private var recorder: AudioRecord? = null
    private var reader: Thread? = null
    private var stopRequested = AtomicBoolean(false)
    private var started = false
    private var done = true
    private var transcriptBytes: ByteArray? = null
    private var error = ""
    // Live VAD onset of the current session (set on the record thread, read by poll). Lets the
    // WebView know that speech is already in progress before the capture finishes.
    @Volatile private var speechLive = false

    fun start(id: String, seed: ShortArray = shortArrayOf()): Map<String, Any> {
        var failure: Throwable? = null
        val result = synchronized(lock) {
            require(id.isNotBlank() && id.length <= 100) { "Invalid capture session id." }
            // A second start while active is a caller error and must NOT report a finish: that would
            // release the pause owned by the capture that is still running.
            check(done) { "An AudioRecord capture is already active." }
            requestId = id
            done = false
            started = false
            error = ""
            transcriptBytes = null
            speechLive = false
            stopRequested = AtomicBoolean(false)
            try {
                openAndStartLocked(id, seed)
            } catch (t: Throwable) {
                // Startup failure: release ownership so the next start works without cancel().
                failure = t
                recorder = null
                reader = null
                started = false
                done = true
                requestId = ""
                transcriptBytes = null
                null
            }
        }
        failure?.let { t ->
            // Report exactly once so the owner (PhonePlugin audioCapture.onFinished) ends the wake pause.
            onFinished(id, t.message ?: t.javaClass.simpleName, false, null)
            throw t
        }
        return result ?: error("Audio capture start produced no result.")
    }

    private fun openAndStartLocked(id: String, seed: ShortArray): Map<String, Any> {
        val min = AudioRecord.getMinBufferSize(
            AudioCaptureFormat.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        require(min > 0) { "AudioRecord reported an invalid minimum buffer size." }
        val local = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            AudioCaptureFormat.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, AudioCaptureFormat.CHUNK_SAMPLES * 4),
        )
        recorder = local
        try {
            check(local.state == AudioRecord.STATE_INITIALIZED) { "AudioRecord initialization failed." }
            local.startRecording()
            check(local.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "AudioRecord did not start." }
        } catch (t: Throwable) {
            try { local.release() } catch (_: Throwable) { }
            throw t
        }
        started = true
        val idAtStart = id
        reader = Thread({ recordLoop(local, idAtStart, seed) }, "NexAudioCapture").apply {
            priority = Thread.MAX_PRIORITY
            start()
        }
        return mapOf("ok" to true, "id" to id, "done" to false, "listening" to true)
    }

    private fun recordLoop(local: AudioRecord, id: String, seed: ShortArray) {
        val preRoll = CapturePreRollBuffer(AudioCaptureFormat.SAMPLE_RATE * AudioCaptureFormat.PRE_ROLL_MS / 1000)
        val output = ShortArrayOutputStream()
        val vad = AudioCaptureVad(trailingSilenceMs = AudioCaptureFormat.TRAILING_SILENCE_MS)
        var copiedPreRoll = false
        val chunk = ShortArray(AudioCaptureFormat.CHUNK_SAMPLES)
        var failure = ""
        try {
            while (!stopRequested.get()) {
                val n = local.read(chunk, 0, chunk.size, AudioRecord.READ_BLOCKING)
                if (n < 0) throw IllegalStateException("AudioRecord.read failed ($n).")
                if (n == 0) continue
                if (isMasked()) continue // acknowledgement/playback must not enter user audio or VAD
                val ended = vad.accept(chunk, n)
                if (vad.speechStarted) speechLive = true
                preRoll.add(chunk, n)
                if (vad.speechStarted) {
                    if (!copiedPreRoll) {
                        seed.forEach(output::write)
                        preRoll.snapshot().forEach(output::write)
                        copiedPreRoll = true
                    } else {
                        for (i in 0 until n) output.write(chunk[i])
                    }
                }
                if (ended) break
            }
        } catch (t: Throwable) {
            if (!stopRequested.get()) failure = t.message ?: t.javaClass.simpleName
        } finally {
            try { if (local.recordingState == AudioRecord.RECORDSTATE_RECORDING) local.stop() } catch (_: Throwable) { }
            try { local.release() } catch (_: Throwable) { }
            val pcm = if (vad.speechStarted && failure.isEmpty()) pcm16Wav(output.toShortArray(), AudioCaptureFormat.SAMPLE_RATE) else null
            synchronized(lock) {
                if (requestId == id) {
                    recorder = null
                    reader = null
                    started = false
                    done = true
                    error = failure
                    transcriptBytes = pcm
                }
            }
            onFinished(id, failure, pcm != null, pcm)
        }
    }

    fun poll(id: String): Map<String, Any> = synchronized(lock) {
        val owns = requestId == id
        mapOf(
            "ok" to owns,
            "id" to id,
            "done" to (owns && done),
            "listening" to (owns && started && !done),
            "speech" to (owns && transcriptBytes != null),
            "speechStarted" to (owns && speechLive),
            "error" to if (owns) error else "Capture session not found.",
        )
    }

    fun stop(id: String): Map<String, Any> {
        val target: Thread?
        synchronized(lock) {
            check(requestId == id) { "Capture session not found." }
            if (!done) {
                stopRequested.set(true)
                try { recorder?.stop() } catch (_: RuntimeException) { }
            }
            target = reader
        }
        target?.join(2_500L)
        return synchronized(lock) {
            check(done) { "Audio capture is still closing." }
            val wav = transcriptBytes
            mapOf(
                "ok" to true,
                "id" to id,
                "done" to true,
                "speech" to (wav != null),
                "audio" to (wav?.let { android.util.Base64.encodeToString(it, android.util.Base64.NO_WRAP) } ?: ""),
                "error" to error,
            )
        }
    }

    fun cancel(id: String): Map<String, Any> {
        val target: Thread?
        synchronized(lock) {
            if (requestId != id) return mapOf("ok" to false, "id" to id, "done" to true)
            stopRequested.set(true)
            try { recorder?.stop() } catch (_: RuntimeException) { }
            target = reader
        }
        target?.join(2_500L)
        synchronized(lock) {
            transcriptBytes = null
            requestId = ""
            done = true
            return mapOf("ok" to true, "id" to id, "done" to true)
        }
    }

    fun destroy() {
        val id = synchronized(lock) { requestId }
        if (id.isNotEmpty()) cancel(id)
    }

    private class ShortArrayOutputStream {
        private var values = ShortArray(16_000)
        private var size = 0
        fun write(value: Short) {
            if (size == values.size) values = values.copyOf(values.size * 2)
            values[size++] = value
        }
        fun toShortArray() = values.copyOf(size)
    }
}
