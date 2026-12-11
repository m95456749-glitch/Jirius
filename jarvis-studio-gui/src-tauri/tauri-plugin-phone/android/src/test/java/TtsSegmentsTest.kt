package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The script split decides which voice reads which run, so it is pinned down here: Persian on the
 * built-in neural voice, Latin words on the phone's engine, and digits/punctuation staying with
 * the word next to them rather than flipping voices mid-sentence.
 */
class TtsSegmentsTest {

    private fun parts(text: String) = TtsSegments.split(text).map { it.text to it.persian }

    @Test
    fun `pure persian is one run for the built-in voice`() {
        assertEquals(listOf("سلام دوستان" to true), parts("سلام دوستان"))
    }

    @Test
    fun `pure english is one run for the system voice`() {
        assertEquals(listOf("Hello world" to false), parts("Hello world"))
    }

    @Test
    fun `latin words inside persian switch voices and back`() {
        assertEquals(
            listOf("سلام، امروز" to true, "Groq API" to false, "را تست کردم." to true),
            parts("سلام، امروز Groq API را تست کردم."),
        )
    }

    @Test
    fun `digits stay with the neighbouring script`() {
        assertEquals(listOf("Groq 123 API" to false), parts("Groq 123 API"))
        assertEquals(listOf("سلام 123 درصد" to true), parts("سلام 123 درصد"))
        assertEquals(listOf("۲۳ درصد" to true), parts("۲۳ درصد"))
    }

    @Test
    fun `leading neutral words take the next script`() {
        assertEquals(listOf("123 Groq" to false), parts("123 Groq"))
    }

    @Test
    fun `punctuation-only words do not flip the voice`() {
        assertEquals(listOf("سلام ! دوستان" to true), parts("سلام ! دوستان"))
    }

    @Test
    fun `zwnj keeps persian words together`() {
        assertEquals(listOf("می‌شود" to true), parts("می‌شود"))
    }

    @Test
    fun `blank text has no parts`() {
        assertEquals(emptyList<TtsSegments.Part>(), TtsSegments.split("   "))
        assertEquals(emptyList<TtsSegments.Part>(), TtsSegments.split(""))
    }

    @Test
    fun `adjacent scripts split without spaces`() {
        assertEquals(listOf("سلام" to true, "API" to false, "خوب" to true), parts("سلامAPIخوب"))
    }

    @Test
    fun `persian numerals in latin text do not select persian voice`() {
        assertEquals(listOf("API ۱۲۳" to false), parts("API ۱۲۳"))
    }

    @Test
    fun `punctuation and digits use the selected default language when alone`() {
        assertEquals(listOf(TtsSegments.Part("123 !", false)), TtsSegments.split("123 !", false))
        assertEquals(listOf(TtsSegments.Part("۱۲۳ !", true)), TtsSegments.split("۱۲۳ !", true))
    }

    @Test
    fun `emoji and combining marks do not break script runs`() {
        assertEquals(listOf("سلام😊" to true, "API" to false), parts("سلام😊API"))
        assertEquals(listOf("مِهر" to true), parts("مِهر"))
    }

}
