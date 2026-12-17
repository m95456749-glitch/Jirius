package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeNativeSpeechPolicyTest {
    @Test fun requiresMicrophonePermissionAndAnInstalledRecognizer() {
        assertTrue(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "android", true, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "android", false, true))
        assertFalse(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "android", true, false))
    }

    @Test fun secondaryVariablesNeverSuppressTheZeroTouchChain() {
        // The listener cannot run without the user's provider choice and audio consent
        // (revoking it stops the service), so an unreadable Keystore entry or a different
        // provider label must not silently skip janam → STT.
        assertTrue(WakeNativeSpeechPolicy.eligible(null, null, true, true))
        assertTrue(WakeNativeSpeechPolicy.eligible(null, "groq", true, true))
        assertTrue(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "groq", true, true))
        assertTrue(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "google", true, true))
        assertTrue(WakeNativeSpeechPolicy.eligible("audio-transcription-v1", "off", true, true))
        assertTrue(WakeNativeSpeechPolicy.localProvider("android"))
        assertFalse(WakeNativeSpeechPolicy.localProvider("groq"))
        assertEquals("audio-transcription-v1", WakeNativeSpeechPolicy.CONSENT)
    }

    @Test fun sessionIdsAreValidRecognizerIdsPerWakeSequence() {
        assertEquals("wake-1", WakeNativeSpeechPolicy.sessionId(1))
        NativeSpeechPolicy.validateId(WakeNativeSpeechPolicy.sessionId(Int.MAX_VALUE))
        assertEquals("fa", WakeNativeSpeechPolicy.LANGUAGE)
    }
}
