package com.jarvis.phone

/** Focus and route ownership for one reply, independently testable without Android hardware. */
internal interface SpeechAudioBackend {
    fun requestFocus(onLoss: () -> Unit): Boolean
    fun registerNoisy(onNoisy: () -> Unit)
    fun unregisterNoisy()
    fun abandonFocus()
}

internal class SpeechAudioSession(
    private val backend: SpeechAudioBackend,
    private val onInterrupted: () -> Unit,
) {
    private var active = false
    private var serial = 0L

    /** Retain the same session for a replacement reply; return false if focus is denied. */
    fun begin(): Boolean {
        if (active) return true
        val token = ++serial
        val interrupt = { if (active && serial == token) onInterrupted() }
        val granted = try { backend.requestFocus(interrupt) } catch (_: Exception) { false }
        if (!granted) return false
        active = true
        return try {
            backend.registerNoisy(interrupt)
            true
        } catch (_: Exception) {
            end()
            false
        }
    }

    fun end() {
        if (!active) return
        active = false
        serial++
        try { backend.unregisterNoisy() } catch (_: Exception) { }
        try { backend.abandonFocus() } catch (_: Exception) { }
    }
}
