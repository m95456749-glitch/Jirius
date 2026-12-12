package com.jarvis.phone

/**
 * Text for the built-in Persian voice.
 *
 * The web layer strips Markdown. Number and date pronunciation depends on the voice; here only what
 * cannot read is dropped (emoji, quotes, brackets, bullets — they become a pause at most). Nothing
 * is appended: a trailing full stop was tried against the clipped last syllable of the Piper
 * Persian voices and did not help, so the player adds a breath of silence instead.
 *
 * Only compiled when the voice was fetched (see `scripts/fetch-tts-fa.mjs`).
 */
object TtsText {
    private const val ZWNJ = 0x200C
    private val KEEP_PUNCT = charArrayOf('.', ',', '!', '?', '؟', '،', '؛', ':', ';')
    private const val PERSIAN_DECIMAL_SEPARATOR = 0x066B // ٫ → .

    fun prepare(text: String?): String {
        if (text.isNullOrEmpty()) return ""
        val out = StringBuilder(text.length + 2)
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            i += Character.charCount(cp)
            when {
                Character.isLetterOrDigit(cp) || cp == ZWNJ -> out.appendCodePoint(cp)
                KEEP_PUNCT.any { it.code == cp } -> out.appendCodePoint(cp)
                cp == PERSIAN_DECIMAL_SEPARATOR -> out.append('.')
                else -> out.append(' ')
            }
        }
        return out.toString().replace(Regex("\\s+"), " ").trim()
    }

    /** Bound each native generation while retaining punctuation and all non-whitespace text. */
    fun chunks(text: String, maxLength: Int = 300): List<String> {
        require(maxLength >= 2)
        val result = mutableListOf<String>()
        var start = 0
        while (start < text.length) {
            while (start < text.length && text[start].isWhitespace()) start++
            if (start >= text.length) break
            var end = minOf(start + maxLength, text.length)
            if (end < text.length) {
                // Prefer a sentence boundary, then a word boundary, without making tiny chunks.
                val minimum = start + maxLength / 3
                val sentence = text.lastIndexOfAny(charArrayOf('.', '!', '?', '؟', '؛', ';'), end - 1)
                val space = text.lastIndexOf(' ', end - 1)
                end = when {
                    sentence >= minimum -> sentence + 1
                    space >= minimum -> space + 1
                    else -> end
                }
                // Do not split supplementary characters between their UTF-16 surrogates.
                if (end < text.length && end > start && Character.isHighSurrogate(text[end - 1]) && Character.isLowSurrogate(text[end])) end--
            }
            result.add(text.substring(start, end).trim())
            start = end
        }
        return result
    }

}
