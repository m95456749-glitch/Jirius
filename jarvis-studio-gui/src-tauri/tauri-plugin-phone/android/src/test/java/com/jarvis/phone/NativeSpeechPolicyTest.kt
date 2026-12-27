package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeSpeechPolicyTest {
    private fun rejected(block: () -> Unit) {
        var rejected = false
        try { block() } catch (_: IllegalArgumentException) { rejected = true }
        catch (_: IllegalStateException) { rejected = true }
        assertTrue(rejected)
    }
    @Test fun endpointingUsesTheCurrentWakeConversationBounds() {
        assertEquals(2800L, NativeSpeechPolicy.COMPLETE_SILENCE_MS)
        assertEquals(2200L, NativeSpeechPolicy.POSSIBLY_COMPLETE_SILENCE_MS)
        assertEquals(30000L, NativeSpeechPolicy.MINIMUM_INPUT_MS)
        assertEquals(9000L, NativeSpeechPolicy.POST_SPEECH_WATCHDOG_MS)
        assertEquals(6000L, NativeSpeechPolicy.FOLLOW_UP_SILENCE_MS)
        assertEquals(8000L, NativeSpeechPolicy.FOLLOW_UP_WATCHDOG_MS)
        assertEquals(250L, NativeSpeechPolicy.RECOGNIZER_BUSY_RETRY_DELAY_MS)
        assertTrue(NativeSpeechPolicy.shouldRetryRecognizerStart(NativeSpeechPolicy.ERROR_AUDIO, false))
        assertTrue(NativeSpeechPolicy.shouldRetryRecognizerStart(NativeSpeechPolicy.ERROR_RECOGNIZER_BUSY, false))
        assertTrue(!NativeSpeechPolicy.shouldRetryRecognizerStart(NativeSpeechPolicy.ERROR_AUDIO, true))
        assertTrue(!NativeSpeechPolicy.shouldRetryRecognizerStart(7, false))
    }
    @Test fun persianUsesTheOfficialIranLocale() {
        assertEquals("fa-IR", NativeSpeechPolicy.locale("fa"))
        assertEquals("en-US", NativeSpeechPolicy.locale("en"))
    }
    @Test fun rejectsEmptyOddAndOversizedPcm() {
        rejected { NativeSpeechPolicy.validatePcm(byteArrayOf(), 33) }
        rejected { NativeSpeechPolicy.validatePcm(byteArrayOf(1), 33) }
        rejected { NativeSpeechPolicy.validatePcm(ByteArray(2_000_002), 33) }
    }
    @Test fun acceptsBoundedPcmOnAndroid13AndLater() {
        NativeSpeechPolicy.validatePcm(ByteArray(32_000), 33)
        NativeSpeechPolicy.validatePcm(ByteArray(2_000_000), 36)
    }
    @Test fun doesNotSilentlyReplaceRecordedAudioWithLiveMicOnOldAndroid() {
        rejected { NativeSpeechPolicy.validatePcm(ByteArray(32_000), 32) }
    }
    @Test fun requiresBoundedSessionIdentity() {
        rejected { NativeSpeechPolicy.validateId("") }
        rejected { NativeSpeechPolicy.validateId("x".repeat(101)) }
        NativeSpeechPolicy.validateId("session-1")
    }
}
