package com.jarvis.phone
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
class WakeDecodeGateTest {
    @Test fun idleDoesNotDecodeAndSpeechHasABoundedTail() {
        val gate = WakeDecodeGate()
        assertFalse(gate.active(1000, false))
        assertTrue(gate.active(1080, true))
        assertTrue(gate.active(2500, false))
        assertFalse(gate.active(2600, false))
        assertTrue(gate.active(3000, true))
        assertFalse(gate.active(4600, false))
    }
}
