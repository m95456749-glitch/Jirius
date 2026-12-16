package com.jarvis.phone

import org.junit.Assert.assertTrue
import org.junit.Test

class WakeHapticsTest {
    @Test fun wakePulseIsShortAndGentle() {
        assertTrue(WakeHaptics.DURATION_MS in 40L..50L)
        assertTrue(WakeHaptics.AMPLITUDE in 1..50)
    }
}
