package com.jarvis.phone

/** No acoustic inference in a quiet room. Keep a short decoder tail after speech
 * for stable partial hypotheses; microphone reads and tiny RMS updates continue. */
internal class WakeDecodeGate(private val tailMs: Long = 1500L) {
    private var until = Long.MIN_VALUE
    fun active(now: Long, speech: Boolean): Boolean {
        if (speech) until = now + tailMs
        return now <= until
    }
}
