package com.jarvis.phone

import java.nio.charset.StandardCharsets

/** Text normalization and SSML-safe chunking for the Edge Read Aloud request limit. */
internal data class EdgeTtsVoiceSegment(val text: String, val voice: String)

internal object EdgeTtsText {
    // Keep below the service's 4096-byte limit, including SSML escaping and envelope overhead.
    const val MAX_ESCAPED_TEXT_BYTES = 1_200

    fun split(text: String): List<String> {
        val clean = sanitizeXmlText(text)
            .replace(Regex("[ \\t\\r]+"), " ")
            .replace(Regex("\\n{2,}"), "\\n")
            .trim()
        if (clean.isEmpty()) return emptyList()
        // Keep short replies in one bounded text chunk. The native worker creates
        // separate one-voice Edge turns for language changes within this chunk.
        if (escapedByteLength(clean) <= MAX_ESCAPED_TEXT_BYTES) {
            return listOf(clean.replace(Regex("\\s+"), " "))
        }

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

    /** Route Latin runs of at least three words to Emma; short words use the request's
     * preferred voice (normally Dilara in Persian-mode after known loanwords normalize).
     * The returned text remains literal and ordered for separate one-voice SSML turns. */
    fun routeByVoice(text: String, preferredVoice: String): List<EdgeTtsVoiceSegment> {
        val latinWord = "[A-Za-z][A-Za-z0-9]*(?:[’'-][A-Za-z0-9]+)*"
        val phrase = Regex("(?<![A-Za-z])$latinWord(?:[\\s,;:]+$latinWord)*(?:[.!?]+)?(?![A-Za-z])")
        val hasPersian = Regex("[\\u0600-\\u06FF]").containsMatchIn(text)
        val fallbackVoice = if (hasPersian && preferredVoice.startsWith("fa-IR-")) preferredVoice
            else if (hasPersian) ProsodyProfile.PERSIAN_VOICE else preferredVoice
        val result = mutableListOf<EdgeTtsVoiceSegment>()
        var leadingNonSpeech = ""
        fun append(value: String, voice: String) {
            if (value.isEmpty()) return
            if (value.none(Char::isLetterOrDigit)) {
                val previous = result.lastOrNull()
                if (previous == null) leadingNonSpeech += value
                else result[result.lastIndex] = previous.copy(text = previous.text + value)
                return
            }
            val textWithLeading = leadingNonSpeech + value
            leadingNonSpeech = ""
            val previous = result.lastOrNull()
            if (previous != null && previous.voice == voice) {
                result[result.lastIndex] = previous.copy(text = previous.text + textWithLeading)
            } else result += EdgeTtsVoiceSegment(textWithLeading, voice)
        }

        var cursor = 0
        for (match in phrase.findAll(text)) {
            var start = match.range.first
            var end = match.range.last + 1
            // Attach quote marks around a Latin phrase to its voice turn, rather than
            // creating a punctuation-only turn with the fallback voice.
            while (start > cursor && text[start - 1] in "«“\"'(") start--
            while (end < text.length && text[end] in "»”\"')]") end++
            append(text.substring(cursor, start), fallbackVoice)
            val run = text.substring(start, end)
            // Unmapped Latin tokens must never reach Dilara as raw Latin text.
            val voice = if (Regex("[A-Za-z]").containsMatchIn(run)) "en-US-EmmaMultilingualNeural" else fallbackVoice
            append(run, voice)
            cursor = end
        }
        append(text.substring(cursor), fallbackVoice)
        return result
    }

    private fun wordCount(text: String): Int =
        Regex("[\\p{L}\\p{N}]+(?:\u200C[\\p{L}\\p{N}]+)*").findAll(text).count()

    private fun appendBounded(text: String, chunks: MutableList<String>) {
        if (escapedByteLength(text) <= MAX_ESCAPED_TEXT_BYTES) chunks += text
        else appendBoundedWords(text, chunks).takeIf(String::isNotEmpty)?.let(chunks::add)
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
