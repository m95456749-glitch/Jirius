package com.jarvis.phone

import java.nio.charset.StandardCharsets

/** Text normalization and SSML-safe chunking for the Edge Read Aloud request limit. */
internal object EdgeTtsText {
    // Keep below the service's 4096-byte limit, including SSML escaping and envelope overhead.
    const val MAX_ESCAPED_TEXT_BYTES = 1_200

    fun split(text: String): List<String> {
        val clean = sanitizeXmlText(text)
            .replace(Regex("[ \\t\\r]+"), " ")
            .replace(Regex("\\n{2,}"), "\\n")
            .trim()
        if (clean.isEmpty()) return emptyList()

        val chunks = mutableListOf<String>()
        // Keep short comma-led conversational phrases in the same synthesis call.
        // The JS sentence buffer follows the same rule; native speak() must too.
        val sentences = Regex("(?<=[.!?؟۔;؛])(?:[ \\t]+|\\n+)|\\n+").split(clean)
        var pending = ""
        for (sentence in sentences) {
            val part = listOf(pending, sentence.trim()).filter { it.isNotEmpty() }.joinToString(" ")
            pending = ""
            if (part.isEmpty()) continue
            if ((part.endsWith(",") || part.endsWith("،")) && wordCount(part) < 4) {
                pending = part
                continue
            }
            appendBounded(part, chunks)
        }
        if (pending.isNotEmpty()) appendBounded(pending, chunks)
        return chunks
    }

    private fun wordCount(text: String): Int =
        Regex("[\\p{L}\\p{N}]+(?:\u200C[\\p{L}\\p{N}]+)*").findAll(text).count()

    private fun appendBounded(text: String, chunks: MutableList<String>) {
        if (escapedByteLength(text) <= MAX_ESCAPED_TEXT_BYTES) chunks += text
        else appendBoundedWords(text, chunks).takeIf(String::isNotEmpty)?.let(chunks::add)
    }

    /** XML 1.0 escaping, applied only when constructing SSML. Invalid control/surrogate
     * code points are dropped so arbitrary user text can never produce malformed XML. */
    fun escapeXml(text: String): String = xml10Safe(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&apos;")

    private fun xml10Safe(text: String): String = buildString(text.length) {
        var offset = 0
        while (offset < text.length) {
            val codePoint = Character.codePointAt(text, offset)
            val valid = codePoint == 0x9 || codePoint == 0xA || codePoint == 0xD ||
                codePoint in 0x20..0xD7FF || codePoint in 0xE000..0xFFFD ||
                codePoint in 0x10000..0x10FFFF
            if (valid) appendCodePoint(codePoint)
            offset += Character.charCount(codePoint)
        }
    }

    internal fun escapedByteLength(text: String): Int =
        escapeXml(text).toByteArray(StandardCharsets.UTF_8).size

    private fun appendBoundedWords(part: String, chunks: MutableList<String>): String {
        var current = StringBuilder()
        fun flush() {
            if (current.isNotEmpty()) chunks += current.toString()
            current = StringBuilder()
        }

        for (word in part.split(Regex("\\s+"))) {
            if (word.isEmpty()) continue
            if (escapedByteLength(word) > MAX_ESCAPED_TEXT_BYTES) {
                flush()
                val codePoints = word.codePoints().toArray()
                var run = StringBuilder()
                for (codePoint in codePoints) {
                    val character = StringBuilder().appendCodePoint(codePoint).toString()
                    val candidate = run.toString() + character
                    if (run.isNotEmpty() && escapedByteLength(candidate) > MAX_ESCAPED_TEXT_BYTES) {
                        chunks += run.toString()
                        run = StringBuilder()
                    }
                    run.appendCodePoint(codePoint)
                }
                if (run.isNotEmpty()) current.append(run)
                continue
            }

            val candidate = if (current.isEmpty()) word else "${current} $word"
            if (escapedByteLength(candidate) <= MAX_ESCAPED_TEXT_BYTES) {
                if (current.isNotEmpty()) current.append(' ')
                current.append(word)
            } else {
                flush()
                current.append(word)
            }
        }
        val remainder = current.toString()
        return remainder
    }

    private fun sanitizeXmlText(text: String): String = buildString(text.length) {
        text.codePoints().toArray().forEach { codePoint ->
            val valid = codePoint == 0x9 || codePoint == 0xA || codePoint == 0xD ||
                (codePoint in 0x20..0xD7FF) || (codePoint in 0xE000..0xFFFD) ||
                (codePoint in 0x10000..0x10FFFF)
            if (valid) appendCodePoint(codePoint) else append(' ')
        }
    }
}
