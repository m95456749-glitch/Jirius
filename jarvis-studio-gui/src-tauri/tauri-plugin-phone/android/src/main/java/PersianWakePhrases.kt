package com.jarvis.phone

/** Shared semantics for constrained acoustic decoding and transcript validation.
 * Exact leading address only: never wake on a mention inside a conversation. */
internal object PersianWakePhrases {
    val phrases = listOf("نکس بیدار شو", "نکس فعال شو", "سلام نکس", "نکس", "نیکس")
    private val trigger = Regex("^(?:(?:سلام\\s+)?(?:نکس|نیکس|neks|nex))(?:\\s+(?:بیدار|فعال)\\s+شو)?(?=$|[\\s،,.!؟?])", RegexOption.IGNORE_CASE)
    fun matches(text: String): Boolean = trigger.containsMatchIn(
        text.replace('\u200c', ' ').replace('ي', 'ی').replace('ك', 'ک').trim(),
    )
}
