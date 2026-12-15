package com.jarvis.phone
import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceBrightnessTest {
    @Test fun relativeStepsUseTheRealSetting() {
        assertEquals(40, DeviceBrightness.step(128, false, 10))
        assertEquals(60, DeviceBrightness.step(128, true, 10))
    }
    @Test fun missingStepDefaultsAndBoundsStaySafe() {
        assertEquals(40, DeviceBrightness.step(128, false, 0))
        assertEquals(1, DeviceBrightness.step(0, false, 90))
        assertEquals(100, DeviceBrightness.step(255, true, 999))
    }
}
