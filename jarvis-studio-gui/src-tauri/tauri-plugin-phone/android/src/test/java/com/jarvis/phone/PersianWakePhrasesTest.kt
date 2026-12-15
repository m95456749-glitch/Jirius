package com.jarvis.phone
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test

class PersianWakePhrasesTest {
    @Test fun acceptsRequestedAddresses() {
        for (phrase in listOf("نکس بیدار شو", "نکس فعال شو", "سلام نکس", "نکس", "Nex", "Neks", "نیکس")) {
            assertTrue(phrase, PersianWakePhrases.matches(phrase))
            assertTrue(PersianWakePhrases.matches("$phrase چراغ قوه رو بزن"))
        }
    }
    @Test fun rejectsSubstringsAndMentions() {
        for (text in listOf("", "next", "annex", "نکست", "من به نکس گفتم", "سلام دوست من")) {
            assertFalse(text, PersianWakePhrases.matches(text))
        }
    }
}
