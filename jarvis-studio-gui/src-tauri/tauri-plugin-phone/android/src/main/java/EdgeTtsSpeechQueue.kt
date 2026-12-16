package com.jarvis.phone

import java.util.ArrayDeque
import java.util.concurrent.CancellationException

/** Bounded producer/consumer queue between streamed LLM sentences and the Edge worker. */
internal class EdgeTtsSpeechQueue(
    private val maxUtf8Bytes: Int = 64 * 1024,
) {
    private val lock = Object()
    private val chunks = ArrayDeque<String>()
    private var acceptedBytes = 0
    private var closed = false
    private var cancelled = false

    fun offer(text: String): Boolean {
        if (text.isBlank()) return false
        val size = text.toByteArray(Charsets.UTF_8).size
        synchronized(lock) {
            if (closed || cancelled || acceptedBytes + size > maxUtf8Bytes) return false
            chunks.addLast(text)
            acceptedBytes += size
            lock.notifyAll()
        }
        return true
    }

    /** Returns null only after finish() and after the final queued sentence is drained. */
    @Throws(InterruptedException::class, CancellationException::class)
    fun take(): String? = synchronized(lock) {
        while (chunks.isEmpty() && !closed && !cancelled) lock.wait()
        if (cancelled) throw CancellationException("Edge TTS stream was cancelled.")
        if (chunks.isEmpty() && closed) return@synchronized null
        chunks.removeFirst()
    }

    fun finish(): Boolean = synchronized(lock) {
        if (closed || cancelled) return@synchronized false
        closed = true
        lock.notifyAll()
        true
    }

    fun cancel() {
        synchronized(lock) {
            if (cancelled) return
            cancelled = true
            closed = true
            chunks.clear()
            lock.notifyAll()
        }
    }
}
