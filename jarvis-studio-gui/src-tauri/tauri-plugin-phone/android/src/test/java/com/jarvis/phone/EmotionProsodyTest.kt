package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EmotionProsodyTest {
    @Test
    fun sadPersianTextIsDetectedAndKeepsDilaraAsTheOnlyVoice() {
        val reading = EmotionDetector.detect("امروز خیلی دلم گرفته، از دست دادمش")
        assertEquals(Emotion.SAD, reading.emotion)
        assertTrue(reading.intensity > 0f)
        val prosody = ProsodyProfile.forReading(reading)
        // Soft and unhurried while staying within the requested rate/pitch band.
        assertEquals("-8%", prosody.rate)
        assertEquals("+1Hz", prosody.pitch)
        assertEquals("fa-IR-DilaraNeural", ProsodyProfile.PERSIAN_VOICE)
        assertTrue(ProsodyProfile.ALLOWED_VOICES.contains("fa-IR-DilaraNeural"))
    }

    @Test
    fun excitementIsBrighterAndFaster() {
        val reading = EmotionDetector.detect("قبول شدم! خیلی خوشحالم!")
        assertEquals(Emotion.HAPPY, reading.emotion)
        val prosody = ProsodyProfile.forReading(reading)
        assertEquals("+5%", prosody.rate)
        assertEquals("+6%", prosody.pitch)
    }

    @Test
    fun angerIsDeEscalatedNotMirrored() {
        val reading = EmotionDetector.detect("اعصابم خرد شد، واقعاً عصبانی‌ام")
        assertEquals(Emotion.ANGRY, reading.emotion)
        val prosody = ProsodyProfile.forReading(reading)
        // Calm: keep rate slower than neutral and pitch inside the warm target range.
        assertEquals("-7%", prosody.rate)
        assertEquals("+1Hz", prosody.pitch)
    }

    @Test
    fun anxietyReadsAsCalmAndReassuring() {
        val reading = EmotionDetector.detect("خیلی نگرانم، استرس دارم")
        assertEquals(Emotion.ANXIOUS, reading.emotion)
        val prosody = ProsodyProfile.forReading(reading)
        assertTrue(prosody.rate.startsWith("-"))
    }

    @Test
    fun neutralKeepsHistoricDilaraValueAndEmptyCue() {
        val reading = EmotionDetector.detect("لطفاً ساعت ۷ رو یادآوری کن برای جلسه فردا صبح")
        assertEquals(Emotion.NEUTRAL, reading.emotion)
        assertEquals(Prosody.NEUTRAL, ProsodyProfile.forReading(reading))
        assertEquals("", CompanionPersona.promptNote(EmotionReading(Emotion.NEUTRAL, 0f, false)))
    }

    @Test
    fun negatedEmotionIsNotMisread() {
        val reading = EmotionDetector.detect("عصبانی نیستم")
        assertTrue(reading.emotion != Emotion.ANGRY)
    }

    @Test
    fun briefGreetingIsFlaggedAndGetsABriefNote() {
        val reading = EmotionDetector.detect("سلام")
        assertTrue(reading.brevity)
        val note = CompanionPersona.promptNote(reading)
        assertTrue(note.contains("brief"))
        assertTrue(note.contains("عادی"))
    }

    @Test
    fun ssmlCarriesModulatedProsodyAndPreservesPersianPunctuation() {
        val reading = EmotionDetector.detect("خیلی خوشحالم!")
        val prosody = ProsodyProfile.forReading(reading)
        val message = EdgeTtsProtocol.ssmlMessage(
            requestId = "id",
            voice = "fa-IR-DilaraNeural",
            text = "خوبی؟ عالی! خب [micro-pause] بگو، باشه؟",
            timestamp = "now",
            prosody = prosody,
        )
        assertTrue(message.contains("name='fa-IR-DilaraNeural'"))
        assertTrue(message.contains("rate='+5%'"))
        assertTrue(message.contains("pitch='+6%'"))
        assertTrue(message.contains("<break time=\"250ms\"/>"))
        assertTrue(message.contains("خوبی؟ عالی! خب "))
    }

    @Test
    fun nullProsodyUsesTheNaturalUnhurriedBaseline() {
        val message = EdgeTtsProtocol.ssmlMessage("id", "fa-IR-DilaraNeural", "سلام", "now")
        assertTrue(message.contains("rate='+5%'"))
        assertTrue(message.contains("pitch='+6%'"))
        assertTrue(message.contains("volume='+0%'"))
    }

    @Test
    fun malformedProsodyIsClampedToSafeBounds() {
        val clamped = ProsodyProfile.ssmlAttributes(Prosody(rate = "+999%", pitch = "-999Hz", volume = "+999%"))
        assertEquals("+5%", clamped.rate)
        assertEquals("+1Hz", clamped.pitch)
        assertEquals("+20%", clamped.volume)
    }

    @Test
    fun everyEmotionMapsToADistinctBoundedProsody() {
        val seen = mutableSetOf<Prosody>()
        for (emotion in Emotion.values()) {
            val prosody = ProsodyProfile.ssmlAttributes(ProsodyProfile.forReading(EmotionReading(emotion, 0.8f, false)))
            assertTrue(prosody.rate.endsWith("%"))
            assertTrue(prosody.pitch.endsWith("Hz") || prosody.pitch.endsWith("%"))
            assertTrue(prosody.rate.removeSuffix("%").toInt() in -8..5)
            if (prosody.pitch.endsWith("Hz")) assertTrue(prosody.pitch.removeSuffix("Hz").toInt() in 1..6)
            else assertTrue(prosody.pitch.removeSuffix("%").toInt() in -6..6)
            seen += prosody
        }
        // SAD, HAPPY, ANGRY, ANXIOUS, FOCUSED, NEUTRAL are all distinct shapes.
        assertEquals(6, seen.size)
        assertFalse(seen.isEmpty())
    }
}
