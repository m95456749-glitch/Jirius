package com.jarvis.phone

/**
 * Edge-TTS SSML prosody modulation for the one and only voice this app uses:
 * `fa-IR-DilaraNeural`. The emotion that reads off the user's text picks a rate/pitch
 * pair so Dilara sounds warm for sadness, brighter for excitement, steady for focus, and
 * natural otherwise. No other voice is ever requested; the system TTS is never a fallback.
 *
 * Values are bounded strings, including the conversational baseline (+5% rate, +6% pitch),
 * so malformed readings can never emit invalid SSML. Pure JVM — no Android imports.
 */
data class Prosody(val rate: String, val pitch: String, val volume: String = "+0%") {
    companion object {
        /** Bright, warm conversational baseline passed as bounded SSML prosody attributes. */
        val NEUTRAL = Prosody(rate = "+5%", pitch = "+6%")
    }
}

object ProsodyProfile {
    /** Bound SSML attributes while allowing the requested conversational +5% / +6% baseline. */
    private const val MIN_RATE = -8
    private const val MAX_RATE = 5
    private const val MIN_PITCH = 1
    private const val MAX_PITCH = 6

    /**
     * The prosody for [reading]. Neutral replies use the warm conversational baseline;
     * emotional readings may gently adjust it while remaining inside bounded SSML ranges.
     */
    fun forReading(reading: EmotionReading): Prosody = when (reading.emotion) {
        Emotion.NEUTRAL -> Prosody.NEUTRAL
        // Softer, slower, lower: comfort for sadness, never a cartoon sad voice.
        Emotion.SAD -> Prosody(rate = "-8%", pitch = "+1Hz", volume = "-4%")
        // Brighter within the requested unhurried range, with a gentle pitch lift.
        Emotion.HAPPY -> Prosody(rate = "+5%", pitch = "+6%", volume = "+4%")
        // Calm and steady: de-escalate anger rather than mirror it.
        Emotion.ANGRY -> Prosody(rate = "-7%", pitch = "+1Hz", volume = "-2%")
        // Reassuring, even pacing for worry.
        Emotion.ANXIOUS -> Prosody(rate = "-8%", pitch = "+1Hz", volume = "-3%")
        // Efficient and focused: a touch quicker, still within the calm range.
        Emotion.FOCUSED -> Prosody(rate = "+4%", pitch = "+5%")
    }

    /**
     * Allowed Edge voice for the app. The Persian Dilara voice is the only Persian voice
     * used for replies here; English keeps the one multilingual voice. Any other requested
     * voice is rejected before synthesis (same contract as EdgeTtsWebSocket.synthesize).
     */
    val ALLOWED_VOICES: Set<String> = setOf(
        "fa-IR-DilaraNeural",
        "fa-IR-FaridNeural",
        "en-US-EmmaMultilingualNeural",
    )

    /** The default Persian voice, never replaced by a system engine. */
    const val PERSIAN_VOICE: String = "fa-IR-DilaraNeural"

    /** Build the SSML prosody attribute string for [rate]/[pitch]/[volume] after clamping. */
    fun ssmlAttributes(prosody: Prosody): Prosody = Prosody(
        rate = percent(prosody.rate, MIN_RATE, MAX_RATE),
        pitch = pitch(prosody.pitch),
        volume = percent(prosody.volume, -20, 20),
    )

    private val PERCENT = Regex("^([+-]?\\d{1,3})%$")
    private val HERTZ = Regex("^([+-]?\\d{1,3})Hz$")

    private fun percent(value: String, min: Int, max: Int): String {
        val parsed = PERCENT.matchEntire(value)?.groupValues?.get(1)?.toIntOrNull() ?: 0
        val clamped = parsed.coerceIn(min, max)
        return "${if (clamped >= 0) "+" else ""}$clamped%"
    }

    private fun pitch(value: String): String {
        val relative = PERCENT.matchEntire(value)?.groupValues?.get(1)?.toIntOrNull()
        if (relative != null) {
            val clamped = relative.coerceIn(-MAX_PITCH, MAX_PITCH)
            return "${if (clamped >= 0) "+" else ""}$clamped%"
        }
        val parsed = HERTZ.matchEntire(value)?.groupValues?.get(1)?.toIntOrNull() ?: MIN_PITCH
        val clamped = parsed.coerceIn(MIN_PITCH, MAX_PITCH)
        return "${if (clamped >= 0) "+" else ""}${clamped}Hz"
    }
}

/**
 * The conversational persona brief injected ahead of a spoken reply so the model keeps the
 * warm, respectful "رفیق" companion tone and adapts to the emotion it read. Bounded and
 * compact; goes in the per-request note so the stable system-prompt prefix stays cacheable.
 */
object CompanionPersona {
    /** Human-readable Persian label for the emotion, for the note and tests. */
    fun label(emotion: Emotion): String = when (emotion) {
        Emotion.NEUTRAL -> "عادی"
        Emotion.SAD -> "غمگین"
        Emotion.HAPPY -> "شاد"
        Emotion.ANGRY -> "عصبانی"
        Emotion.ANXIOUS -> "نگران"
        Emotion.FOCUSED -> "متمرکز"
    }

    /**
     * A short note to append to the request context for a spoken turn. Empty for a plain
     * neutral turn with no special cue so ordinary requests are byte-identical to before.
     */
    fun promptNote(reading: EmotionReading): String {
        if (reading.emotion == Emotion.NEUTRAL && !reading.brevity) return ""
        val lines = mutableListOf<String>()
        lines += "CONVERSATIONAL CUE\nThe user's last words read as: ${label(reading.emotion)}."
        when (reading.emotion) {
            Emotion.SAD -> lines +=
                "Respond with warmth and steadiness: acknowledge the feeling in one natural phrase, " +
                    "do not perform sympathy, do not ask more than one gentle question, and keep it short."
            Emotion.HAPPY -> lines +=
                "Match the lift: a short, bright, genuine reaction first, then the useful answer."
            Emotion.ANGRY -> lines +=
                "Stay calm and respectful, never mirror irritation; give the fix directly and briefly."
            Emotion.ANXIOUS -> lines +=
                "Reassure plainly, lead with the next concrete step, and avoid alarming or vague wording."
            Emotion.FOCUSED, Emotion.NEUTRAL -> Unit
        }
        if (reading.brevity) lines += "The user said something brief: answer in one short natural sentence."
        return lines.joinToString("\n")
    }
}
