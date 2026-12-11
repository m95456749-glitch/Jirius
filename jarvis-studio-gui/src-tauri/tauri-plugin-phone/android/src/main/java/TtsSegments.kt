package com.jarvis.phone

/** Splits text into Persian and Latin runs without requiring spaces between scripts. */
object TtsSegments {
    data class Part(val text: String, val persian: Boolean)

    private enum class Script { LATIN, PERSIAN, NEUTRAL }

    private fun script(cp: Int): Script {
        // Digits, punctuation, marks and joiners follow their neighbours, not their Unicode block.
        if (!Character.isLetter(cp)) return Script.NEUTRAL
        return when {
            cp in 0x0041..0x005A || cp in 0x0061..0x007A ||
                cp in 0x00C0..0x024F || cp in 0x1E00..0x1EFF -> Script.LATIN
            cp in 0x0600..0x06FF || cp in 0x0750..0x077F ||
                cp in 0x08A0..0x08FF || cp in 0xFB50..0xFDFF ||
                cp in 0xFE70..0xFEFF -> Script.PERSIAN
            else -> Script.NEUTRAL
        }
    }

    /** Neutral-only replies follow the app language; other neutral characters follow a neighbour. */
    fun split(text: String, defaultPersian: Boolean = true): List<Part> {
        val input = text.trim()
        if (input.isEmpty()) return emptyList()
        val codePoints = input.codePoints().toArray()
        val scripts = codePoints.map(::script).toMutableList()
        var previous: Script? = null
        for (i in scripts.indices) {
            if (scripts[i] == Script.NEUTRAL) {
                if (previous != null) scripts[i] = previous
            } else previous = scripts[i]
        }
        var next: Script? = null
        for (i in scripts.indices.reversed()) {
            if (scripts[i] == Script.NEUTRAL) {
                if (next != null) scripts[i] = next
            } else next = scripts[i]
        }
        val fallback = if (defaultPersian) Script.PERSIAN else Script.LATIN
        val parts = mutableListOf<Part>()
        var currentScript: Script? = null
        val current = StringBuilder()
        fun flush() {
            val value = current.toString().trim()
            if (value.isNotEmpty()) parts.add(Part(value, currentScript == Script.PERSIAN))
            current.setLength(0)
        }
        for (i in codePoints.indices) {
            val selected = if (scripts[i] == Script.NEUTRAL) fallback else scripts[i]
            if (currentScript != null && selected != currentScript) flush()
            currentScript = selected
            current.appendCodePoint(codePoints[i])
        }
        flush()
        return parts
    }
}
