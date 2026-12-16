package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThermalGuardTest {
    @Test
    fun healthyDeviceUsesTheNormalPolicy() {
        val policy = ThermalGuard.policyFor(ThermalReading(thermalStatus = 0, batteryTempC = 32.0f))
        assertEquals(ResourcePolicy.NORMAL, policy)
        assertEquals(1.0f, policy.pollingDelayMultiplier, 0.001f)
        assertEquals(8, policy.historyTurns)
        assertTrue(policy.allowPreviews)
        assertTrue(policy.allowWakeListening)
    }

    @Test
    fun moderateThermalStatusThrottlesPollingHistoryAndBackgroundWork() {
        val policy = ThermalGuard.policyFor(ThermalReading(thermalStatus = ThermalReading.MODERATE, batteryTempC = 38f))
        assertEquals("moderate", policy.tier)
        assertTrue(policy.pollingDelayMultiplier > 1f)
        assertTrue(policy.historyTurns < 8)
        assertFalse(policy.allowPreviews)
        assertFalse(policy.allowBackgroundSync)
        assertTrue(policy.allowWakeListening)
    }

    @Test
    fun hotBatteryAloneTriggersThrottling() {
        val policy = ThermalGuard.policyFor(ThermalReading(thermalStatus = 0, batteryTempC = 40.0f))
        assertEquals("moderate", policy.tier)
        assertTrue(policy.pollingDelayMultiplier > 1f)
    }

    @Test
    fun severeHeatTrimsHistoryFurther() {
        val policy = ThermalGuard.policyFor(ThermalReading(thermalStatus = 4, batteryTempC = 42f))
        assertEquals("severe", policy.tier)
        assertEquals(4, policy.historyTurns)
        assertTrue(policy.pollingDelayMultiplier >= 2.5f)
    }

    @Test
    fun emergencyHeatStopsWakeListening() {
        val policy = ThermalGuard.policyFor(ThermalReading(thermalStatus = 5, batteryTempC = 49f))
        assertEquals("emergency", policy.tier)
        assertFalse(policy.allowWakeListening)
        assertEquals(4, policy.historyTurns)
    }

    @Test
    fun unknownReadingsDegradeToNormalNotThrottle() {
        assertEquals(ResourcePolicy.NORMAL, ThermalGuard.policyFor(ThermalReading.UNKNOWN))
    }

    @Test
    fun delayScalingIsBounded() {
        val policy = ThermalGuard.policyFor(ThermalReading(4, 42f))
        assertEquals(250L, ThermalGuard.scaleDelay(100L, policy))
        // Bounded: never more than 5x the base interval.
        assertEquals(500L, ThermalGuard.scaleDelay(100L, ResourcePolicy.NORMAL.copy(pollingDelayMultiplier = 99f)))
    }
}
