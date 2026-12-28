package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The pure JSON contract of the `companion` native bridge command. */
class CompanionBridgeTest {
    @Test
    fun kindFallsBackToFactForUnknownValues() {
        assertEquals("fact", CompanionBridge.kind("fact"))
        assertEquals("name", CompanionBridge.kind("name"))
        assertEquals("fact", CompanionBridge.kind("whatever"))
        assertEquals("fact", CompanionBridge.kind(""))
    }

    @Test
    fun observeCarriesTheReadingCueAndProsody() {
        val reading = EmotionDetector.detect("دلم گرفته و خیلی ناراحتم")
        val prosody = ProsodyProfile.forReading(reading)
        val reply = CompanionBridge.observe(reading, prosody, CompanionPersona.promptNote(reading))
        assertEquals(true, reply["ok"])
        assertEquals("sad", reply["emotion"])
        assertTrue((reply["intensity"] as Double) > 0.0)
        assertEquals(false, reply["brevity"])
        assertTrue((reply["note"] as String).contains("CONVERSATIONAL CUE"))
        @Suppress("UNCHECKED_CAST")
        val prosodyMap = reply["prosody"] as Map<String, Any?>
        assertEquals(prosody.rate, prosodyMap["rate"])
        assertEquals(prosody.pitch, prosodyMap["pitch"])
    }

    @Test
    fun observeOfAPlainRequestHasNoProsodyChangeFromNeutralBaseline() {
        val reading = EmotionDetector.detect("لطفاً وای‌فای را روشن کن و بعدش بگو")
        assertEquals(Emotion.NEUTRAL, reading.emotion)
        val reply = CompanionBridge.observe(reading, ProsodyProfile.forReading(reading), "")
        assertEquals("neutral", reply["emotion"])
        assertEquals(Prosody.NEUTRAL.rate, ProsodyProfile.forReading(reading).rate)
    }

    @Test
    fun stateReportsPolicyFieldsAndThermalTier() {
        val reply = CompanionBridge.state(
            ConversationState.LISTENING,
            true,
            ThermalReading(0, 36.5f),
            ThermalGuard.policyFor(ThermalReading(0, 36.5f)),
        )
        assertEquals("listening", reply["state"])
        assertEquals(true, reply["conversationActive"])
        assertEquals(0, reply["thermalStatus"])
        assertEquals(36.5, reply["batteryTempC"] as Double, 0.001)
        assertEquals("normal", reply["tier"])
        assertEquals(true, reply["allowWakeListening"])
    }

    @Test
    fun stateAtModerateTierReportsBackoff() {
        val hot = ThermalReading(ThermalReading.MODERATE, ThermalReading.HOT_BATTERY_C)
        val policy = ThermalGuard.policyFor(hot)
        val reply = CompanionBridge.state(ConversationState.IDLE, false, hot, policy)
        assertEquals("moderate", reply["tier"])
        assertEquals(false, reply["allowPreviews"])
        assertEquals(false, reply["allowBackgroundSync"])
        assertTrue((reply["pollingDelayMultiplier"] as Double) > 1.0)
    }

    @Test
    fun turnAndBargeAndErrorShapes() {
        val turn = CompanionBridge.turn(ConversationState.AWAITING, true)
        assertEquals("awaiting", turn["state"])
        assertEquals(true, turn["awaitingExpired"])

        val barge = CompanionBridge.barge(true)
        assertEquals(true, barge["ok"])
        assertEquals(true, barge["active"])
        assertFalse(CompanionBridge.barge(false)["active"] as Boolean)

        val err = CompanionBridge.error("Unknown companion action.")
        assertEquals(false, err["ok"])
        assertEquals("Unknown companion action.", err["summary"])
        assertEquals("remembered", CompanionBridge.remember(true)["summary"])
        assertEquals("not stored", CompanionBridge.remember(false)["summary"])
        assertNull(CompanionBridge.context("").get("missing"))
    }
}
