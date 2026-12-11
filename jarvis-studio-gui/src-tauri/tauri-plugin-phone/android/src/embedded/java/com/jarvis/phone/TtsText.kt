package com.jarvis.phone

/**
 * Text for the built-in Persian voice.
 *
 * The web layer already strips Markdown and says numbers in words; here only what the voice model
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
}
