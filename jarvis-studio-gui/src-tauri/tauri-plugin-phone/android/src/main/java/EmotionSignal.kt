package com.jarvis.phone

/**
 * Lightweight, local-only sentiment/emotion detection over the user's Persian (or English)
 * text. No model, no network, no allocation-heavy NLP: a bounded lexicon scan that runs in
 * microseconds on whatever thread already holds the turn.
 *
 * Pure JVM (no Android imports) so the decision table is unit-testable without a device.
 */
enum class Emotion {
    /** Neutral / everyday request: natural, friendly, no special prosody. */
    NEUTRAL,
    /** Sad, tired, hurt, grieving: slower, softer, lower pitch, shorter answers. */
    SAD,
    /** Happy, excited, celebrating: brighter, brisker. */
    HAPPY,
    /** Angry, frustrated, annoyed: calm, slower, de-escalating. */
    ANGRY,
    /** Anxious, worried, stressed: calm, steady, reassuring. */
    ANXIOUS,
    /** Focused, urgent, task work: steady, efficient, slightly quicker. */
    FOCUSED,
}

/**
 * The result of reading one user utterance: the dominant emotion, how strongly it reads
 * (0..1), and whether the wording suggests the user wants a short reply (a bare
 * greeting, thanks, a yes/no).
 */
data class EmotionReading(
    val emotion: Emotion,
    val intensity: Float,
    val brevity: Boolean,
) {
    companion object {
        val NEUTRAL = EmotionReading(Emotion.NEUTRAL, 0f, false)
    }
}

/** Pure Persian + English emotion lexicon and the rules combining it. */
object EmotionDetector {
    // Persian terms are matched on normalized text (Arabic ي/ك folded, ZWNJ removed).
    // Weights: 3 = unmistakable, 2 = strong, 1 = supporting.
    private val SAD = mapOf(
        "غمگین" to 3, "غم" to 2, "ناراحت" to 3, "ناراحتم" to 3, "دلگیر" to 2,
        "افسرده" to 3, "افسردگی" to 2, "خسته‌ام" to 2, "خستم" to 2, "دلم گرفته" to 3,
        "دلم شکسته" to 3, "بی‌حال" to 1, "گریه" to 3, "گریه‌ام" to 3, "گرفتارم" to 1,
        "متاسف" to 1, "متأسف" to 1, "تنهام" to 2, "تنهایی" to 1, "دلتنگ" to 3,
        "دلتنگم" to 3, "از دست دادم" to 3, "فوت کرد" to 3, "مریضم" to 1, "مریض" to 1,
        "دردم" to 1, "سختمه" to 2, "سخته" to 1, "کم آوردم" to 2, "ناامید" to 3,
        "ناامیدم" to 3, "بدبخت" to 2, "بی‌ارزش" to 2, "ازارم" to 1, "اذیت" to 1,
    )
    private val HAPPY = mapOf(
        "خوشحال" to 3, "خوشحالم" to 3, "عالیه" to 2, "عالی" to 2, "فوق‌العاده" to 2,
        "هیجان‌زده" to 3, "هیجان" to 1, "ذوق" to 2, "ذوق‌زده" to 3, "شاد" to 2,
        "شادم" to 3, "خوشبختم" to 3, "خوشبخت" to 2, "موفق شدم" to 3, "موفقیت" to 2,
        "قبول شدم" to 3, "برنده شدم" to 3, "جشن" to 1, "تبریک" to 1, "مرسی" to 1,
        "ممنون" to 1, "دوستت دارم" to 2, "چه عالی" to 2, "به‌به" to 2, "وااای" to 1,
        "اینجانم" to 1, "خونم به جوش اومد" to 0, "awesome" to 2, "great" to 1,
        "happy" to 2, "excited" to 3, "congrats" to 2,
    )
    private val ANGRY = mapOf(
        "عصبانی" to 3, "عصبانی‌ام" to 3, "خشمگین" to 3, "عصبی" to 2, "کلافه" to 2,
        "کلافه‌ام" to 3, "خسته شدم از" to 1, "دیوونه شدم" to 2, "قاطی کردم" to 2,
        "اعصابم خرد" to 3, "خرد شد" to 1, "مزخرف" to 2, "چرت" to 1, "گند" to 1,
        "اصلا خوب نیست" to 1, "مسخره" to 1, "داشتم دیوونه می‌شدم" to 1, "حرص" to 2,
        "حرصم" to 2, "زحمت الکی" to 1, "بدم میاد" to 2, "متنفرم" to 3, "نفرت" to 2,
        "عصبانی شدم" to 3, "angry" to 2, "furious" to 3, "annoyed" to 1,
    )
    private val ANXIOUS = mapOf(
        "نگران" to 3, "نگرانم" to 3, "استرس" to 3, "استرسی" to 2, "اضطراب" to 3,
        "اضطرابی" to 2, "می‌ترسم" to 2, "ترسیدم" to 2, "ترس" to 1, "دلشوره" to 3,
        "دلشوره دارم" to 3, "نمی‌دونم چیکار کنم" to 2, "چه کنم" to 1, "باید چه کنم" to 2,
        "فکر و خیال" to 2, "خیلی فکرم" to 1, "بلاتکلیف" to 1, "وحشت" to 2,
        "panic" to 2, "worried" to 2, "anxious" to 3, "nervous" to 2,
    )
    private val FOCUSED = mapOf(
        "سریع" to 1, "فوری" to 2, "اضطراری" to 2, "عجله" to 2, "زودتر" to 1,
        "کارم" to 1, "تمرکز" to 2, "یادم بنداز" to 1, "تنظیم کن" to 1, "باز کن" to 0,
        "asap" to 2, "quickly" to 1, "urgent" to 2, "focus" to 1,
    )

    // Short conversational acknowledgements where the user clearly wants a brief answer.
    private val GREETINGS = setOf(
        "سلام", "سلام علیکم", "درود", "صبح بخیر", "شب بخیر", "شب خوش", "خوبی",
        "چطوری", "چه خبر", "مرسی", "ممنون", "قربونت", "دمت گرم", "خداحافظ",
        "خدا نگهدار", "خداحافظ", "hi", "hello", "thanks", "thanks!", "bye",
    )

    private val NEGATORS = setOf("نه ", "نیست", "نبود", "نشدم", "ندارم", "نمی", "بدون")
    private val PUNCT = Regex("[\\u064B-\\u065F\\u0670\\s\\u200C]+")
    private val EXCLAIM = Regex("[!؟]{2,}|!+$")

    /** Arabic → Persian letter folding and ZWNJ removal for reliable lexicon matching. */
    fun normalize(text: String): String = text
        .replace('ي', 'ی')
        .replace('ك', 'ک')
        .replace('\u200C', ' ')
        .replace('\u202B', ' ')
        .replace('\u202C', ' ')
        .lowercase()
        .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace(Regex("\\s+"), " ")
        .trim()

    /**
     * Read one utterance. Intensity is the winning score capped to 0..1; a phrase that
     * matches two opposite emotions resolves to the stronger, with the loser cancelled.
     */
    fun detect(text: String): EmotionReading {
        val normalized = normalize(text)
        if (normalized.isEmpty()) return EmotionReading.NEUTRAL

        val scores = linkedMapOf(
            Emotion.SAD to score(normalized, SAD),
            Emotion.HAPPY to score(normalized, HAPPY),
            Emotion.ANGRY to score(normalized, ANGRY),
            Emotion.ANXIOUS to score(normalized, ANXIOUS),
            Emotion.FOCUSED to score(normalized, FOCUSED),
        )
        // Cancel direct contradictions: "عصبانی نیستم" is not angry, "خوشحال نیستم" is not
        // happy. A negation word cancels any emotion that reads in the same clause.
        val negated = NEGATORS.any { normalized.contains(it) }
        var bestEmotion = Emotion.NEUTRAL
        var bestScore = 0
        for ((emotion, value) in scores) {
            val adjusted = if (negated && emotion != Emotion.NEUTRAL) 0 else value
            if (adjusted > bestScore) {
                bestScore = adjusted
                bestEmotion = emotion
            }
        }
        // An exclamation mark alone bumps an already-detected positive emotion one notch.
        if (bestEmotion == Emotion.HAPPY && EXCLAIM.containsMatchIn(text)) bestScore += 1
        val intensity = (bestScore / 4f).coerceIn(0f, 1f)
        val brevity = isBriefUtterance(normalized)
        return EmotionReading(bestEmotion, intensity, brevity)
    }

    private fun score(text: String, lexicon: Map<String, Int>): Int {
        var total = 0
        for ((term, weight) in lexicon) {
            if (term.isEmpty() || weight <= 0) continue
            val haystack = term
            if (text.contains(haystack)) total += weight
        }
        return total
    }

    private fun isBriefUtterance(normalized: String): Boolean {
        val words = normalized.split(' ').filter { it.isNotBlank() }
        if (words.isEmpty() || words.size > 6) return false
        val bare = normalized.replace(Regex("[!.?؟،,;:]"), "").trim()
        if (bare in GREETINGS) return true
        return words.size <= 3
    }
}
