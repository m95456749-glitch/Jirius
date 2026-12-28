package com.jarvis.phone

/** Short, non-blocking lifecycle gate for starting native audio work. No HAL calls run under it. */
internal class AudioLifecycleFence {
    private val lock = Any()
    @Volatile private var closed = false

    fun runIfOpen(action: () -> Unit): Boolean = synchronized(lock) {
        if (closed) return@synchronized false
        action()
        true
    }

    fun close() = synchronized(lock) { closed = true }

    fun isClosed(): Boolean = closed
}
