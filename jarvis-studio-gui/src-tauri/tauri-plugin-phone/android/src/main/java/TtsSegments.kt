package com.jarvis.phone

/**
 * Splits a reply into runs the two voices can each read well.
 *
 * Persian (Arabic script) goes to the built-in neural voice; Latin words inside a Persian reply
 * ("Groq", "API", "Redmi") go to the phone's own engine, which pronounces them properly — the
 * Persian model would read them with Persian phonemes. The app's own language decides whether the
 * split happens at all (see PhonePlugin): an English reply is left whole for the system engine.
 *
 * Pure and side-effect free so it is unit-testable on the JVM (TtsSegmentsTest).
 */
object TtsSegments {

    /** One run of text for one voice. [persian] = the built-in voice, false = the system engine. */
    data class Part(val text: String, val persian: Boolean)

    private enum class Script { LATIN, PERSIAN, NEUTRAL }

    /** Basic Latin plus the accented ranges a reply is likely to contain. */
    private fun isLatin(cp: Int): Boolean =
        cp in 0x0041..0x005A || cp in 0x0061..0x007A || cp in 0x00C0..0x024F || cp in 0x1E00..0x1EFF

    /** Arabic script (which covers Persian) plus the ZWNJ that joins Persian morphemes. */
    private fun isPersianScript(cp: Int): Boolean =
        cp in 0x0600..0x06FF || cp in 0x0750..0x077F || cp in 0x08A0..0x08FF ||
            cp in 0xFB50..0xFDFF || cp in 0xFE70..0xFEFF || cp == 0x200C

    private fun wordScript(word: String): Script {
        var latin = false
        var persian = false
        var i = 0
        while (i < word.length) {
            val cp = word.codePointAt(i)
            i += Character.charCount(cp)
            if (isLatin(cp)) latin = true else if (isPersianScript(cp)) persian = true
        }
        return when {
            latin -> Script.LATIN
            persian -> Script.PERSIAN
            else -> Script.NEUTRAL
        }
    }

    /**
     * Split [text] on script changes. Digits and punctuation carry no script of their own, so they
     * stay with the neighbouring word: "۲۳ درصد" and "Groq API" each stay one part.
     */
    fun split(text: String): List<Part> {
        val words = text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()

        val scripts = words.map { wordScript(it) }.toMutableList()

        // A word with no letters of its own inherits the previous word's script…
        var previous: Script? = null
        for (i in scripts.indices) {
            if (scripts[i] == Script.NEUTRAL) {
                if (previous != null) scripts[i] = previous
            } else {
                previous = scripts[i]
            }
        }
        // …or, at the very start, the next one. Whatever is still neutral (a reply of only digits
        // and punctuation) is read by the Persian voice.
        var next: Script? = null
        for (i in scripts.indices.reversed()) {
            if (scripts[i] == Script.NEUTRAL) {
                if (next != null) scripts[i] = next
            } else {
                next = scripts[i]
            }
        }

        val parts = mutableListOf<Part>()
        val current = StringBuilder()
        var currentScript: Script? = null
        for (i in words.indices) {
            val script = scripts[i]
            if (script != currentScript) {
                if (currentScript != null && current.isNotEmpty()) {
                    parts.add(Part(current.toString(), currentScript != Script.LATIN))
                }
                current.setLength(0)
                currentScript = script
            }
            if (current.isNotEmpty()) current.append(' ')
            current.append(words[i])
        }
        if (currentScript != null && current.isNotEmpty()) {
            parts.add(Part(current.toString(), currentScript != Script.LATIN))
        }
        return parts
    }
}
