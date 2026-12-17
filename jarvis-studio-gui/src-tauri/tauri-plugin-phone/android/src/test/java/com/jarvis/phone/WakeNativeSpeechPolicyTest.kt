package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeNativeSpeechPolicyTest {
    @Test fun requiresConsentProviderPermissionAndRecognizerForTheNativeChain() {
        assertTrue(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "android", true, true))
        // Cloud providers upload audio: they must stay on the JS consent path, never the
        // native-only chain.
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "groq", true, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "google", true, true))
        assertTrue(WakeNativeSpeechPolicy.localProvider("android"))
        assertFalse(WakeNativeSpeechPolicy.localProvider("groq"))
        assertFalse(WakeNativeSpeechPolicy.eligible(null, "android", true, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v2", "android", true, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", null, true, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "off", true, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "android", false, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "android", true, false))
    }

    @Test fun sessionIdsAreValidRecognizerIdsPerWakeSequence() {
        assertEquals("wake-1", WakeNativeSpeechPolicy.sessionId(1))
        NativeSpeechPolicy.validateId(WakeNativeSpeechPolicy.sessionId(Int.MAX_VALUE))
        assertEquals("fa", WakeNativeSpeechPolicy.LANGUAGE)
    }
}
