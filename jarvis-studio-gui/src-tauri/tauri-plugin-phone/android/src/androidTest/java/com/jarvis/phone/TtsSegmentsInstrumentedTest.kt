package com.jarvis.phone

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TtsSegmentsInstrumentedTest {
    @Test
    fun mixedScriptsAndNeutralDigitsUseTheExpectedRuns() {
        assertEquals(
            listOf(TtsSegments.Part("سلام", true), TtsSegments.Part("API ۱۲۳", false), TtsSegments.Part("خوب", true)),
            TtsSegments.split("سلامAPI ۱۲۳ خوب"),
        )
        assertEquals(listOf(TtsSegments.Part("۱۲۳", false)), TtsSegments.split("۱۲۳", false))
    }
}
