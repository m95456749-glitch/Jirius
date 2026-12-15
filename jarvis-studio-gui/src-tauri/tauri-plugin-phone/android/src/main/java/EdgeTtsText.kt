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
        // End each request at a sentence/clause boundary so the first Edge response can
        // enter PCM playback while later clauses are still being synthesized. Newlines and
        // commas are intentional boundaries too: they are frequent in spoken Persian.
        val sentences = Regex("(?<=[.!?؟۔;؛,،])(?:[ \\t]+|\\n+)|\\n+").split(clean)
        for (sentence in sentences) {
            val part = sentence.trim()
            if (part.isEmpty()) continue
            if (escapedByteLength(part) <= MAX_ESCAPED_TEXT_BYTES) chunks += part
            else appendBoundedWords(part, chunks).takeIf(String::isNotEmpty)?.let(chunks::add)
        }
        return chunks
    }

    /** XML 1.0 escaping, applied only when constructing SSML. */
    fun escapeXml(text: String): String = text
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&apos;")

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
