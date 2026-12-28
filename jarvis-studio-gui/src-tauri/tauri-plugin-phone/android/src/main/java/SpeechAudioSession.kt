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
    private var retainedForConversation = false
    private var serial = 0L

    /** Hold one focus grant across every listen/think/speak turn in the capture session. */
    fun beginConversation(): Boolean {
        if (retainedForConversation) return true
        if (!beginLease()) return false
        retainedForConversation = true
        return true
    }

    /** Per-reply ownership for non-conversational TTS. A conversation lease is reused. */
    fun begin(): Boolean = if (active) true else beginLease()

    private fun beginLease(): Boolean {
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
            endLease()
            false
        }
    }

    /** TTS completion must not relinquish focus while the continuous conversation is live. */
    fun end() {
        if (!retainedForConversation) endLease()
    }

    /** Called only when the owning microphone/conversation lease is explicitly closed. */
    fun endConversation() {
        retainedForConversation = false
        endLease()
    }

    private fun endLease() {
        if (!active) return
        active = false
        serial++
        try { backend.unregisterNoisy() } catch (_: Exception) { }
        try { backend.abandonFocus() } catch (_: Exception) { }
    }
}
