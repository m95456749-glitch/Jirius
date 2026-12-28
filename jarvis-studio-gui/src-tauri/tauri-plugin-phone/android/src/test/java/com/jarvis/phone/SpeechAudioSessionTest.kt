package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechAudioSessionTest {
    private class Backend : SpeechAudioBackend {
        var requests = 0
        var registrations = 0
        var unregisters = 0
        var abandons = 0
        var grant = true
        override fun requestFocus(onLoss: () -> Unit): Boolean { requests++; return grant }
        override fun registerNoisy(onNoisy: () -> Unit) { registrations++ }
        override fun unregisterNoisy() { unregisters++ }
        override fun abandonFocus() { abandons++ }
    }

    @Test fun conversationRetainsOneFocusAcrossMultipleSpeechReplies() {
        val backend = Backend()
        val session = SpeechAudioSession(backend) {}
        assertTrue(session.beginConversation())
        repeat(6) {
            assertTrue(session.begin())
            session.end()
        }
        assertEquals(1, backend.requests)
        assertEquals(1, backend.registrations)
        assertEquals(0, backend.abandons)
        session.endConversation()
        assertEquals(1, backend.abandons)
        assertEquals(1, backend.unregisters)
    }

    @Test fun conversationFocusBeginIsIdempotent() {
        val backend = Backend()
        val session = SpeechAudioSession(backend) {}
        assertTrue(session.beginConversation())
        assertTrue(session.beginConversation())
        session.endConversation()
        assertEquals(1, backend.requests)
        assertEquals(1, backend.abandons)
    }

    @Test fun deniedFocusDoesNotCreateOrRetainLease() {
        val backend = Backend().apply { grant = false }
        val session = SpeechAudioSession(backend) {}
        assertFalse(session.beginConversation())
        backend.grant = true
        assertTrue(session.beginConversation())
        assertEquals(2, backend.requests)
        session.endConversation()
        assertEquals(1, backend.abandons)
    }
}
