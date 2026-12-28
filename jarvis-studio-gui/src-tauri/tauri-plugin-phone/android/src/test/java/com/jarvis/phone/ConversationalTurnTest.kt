package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConversationalTurnTest {
    private fun vad(): EnergyVad = EnergyVad(
        minSpeechRms = 0.020f, floorRatio = 2.6f, bargeRatio = 3.4f,
        speechRunMs = 160, endSilenceMs = 900,
    )

    private fun calibrate(vad: EnergyVad, roomRms: Float = 0.010f) {
        repeat(16) { vad.tick(roomRms, 20, false) } // 320 ms of idle room
    }

    @Test
    fun speechStartsAfterSustainedLoudnessAndEndsAfterSilence() {
        val v = vad()
        calibrate(v)
        // Eight loud 20 ms frames (160 ms) are needed to start speech: the first seven
        // do not fire, the eighth does.
        var started = 0
        repeat(7) { if (v.tick(0.10f, 20, false) == VadEvent.SPEECH_STARTED) started++ }
        assertEquals(0, started)
        assertEquals(VadEvent.SPEECH_STARTED, v.tick(0.10f, 20, false))
        assertTrue(v.inSpeech)
        // 900 ms of quiet (45 frames of 20 ms) ends the utterance.
        var end = VadEvent.NONE
        repeat(46) { if (end == VadEvent.NONE) end = v.tick(0.008f, 20, false) }
        assertEquals(VadEvent.SPEECH_ENDED, end)
        assertFalse(v.inSpeech)
    }

    @Test
    fun echoDuringSpeechIsRejectedByTheBargeGuard() {
        val v = vad()
        calibrate(v)
        // NEX's own speaker output at moderate level must NOT barge in.
        var barged = false
        repeat(30) {
            if (v.tick(0.030f, 20, true) == VadEvent.BARGE_IN) barged = true
        }
        assertFalse(barged)
    }

    @Test
    fun aSustainedVoiceOverSpeechTriggersBargeIn() {
        val v = vad()
        calibrate(v)
        var barged = false
        // A clearly louder voice than the echo-guarded threshold fires after the run.
        repeat(12) {
            if (v.tick(0.20f, 20, true) == VadEvent.BARGE_IN) barged = true
        }
        assertTrue(barged)
    }

    @Test
    fun bargeInFiresOnlyOnceUntilSpeechEnds() {
        val v = vad()
        calibrate(v)
        var count = 0
        repeat(60) {
            if (v.tick(0.20f, 20, true) == VadEvent.BARGE_IN) count++
        }
        assertEquals(1, count)
    }

    @Test
    fun turnTakingWalksTheConversationAndFallsBackToWakeLoops() {
        val turns = TurnTakingState(awaitingGraceMs = 8_000L, maxTurns = 2)
        assertEquals(ConversationState.IDLE, turns.state)
        assertFalse(turns.conversationActive)

        turns.onUserConfirms(1_000)
        assertEquals(ConversationState.LISTENING, turns.state)
        assertTrue(turns.conversationActive)

        turns.onSpeechEnded(2_000)
        assertEquals(ConversationState.THINKING, turns.state)

        turns.onSpeakingStarted(3_000)
        assertEquals(ConversationState.SPEAKING, turns.state)

        // After speaking, wait for the user rather than dropping to wake loops.
        turns.onSpeakingFinished(4_000)
        assertEquals(ConversationState.AWAITING, turns.state)
        assertFalse(turns.awaitingExpired(4_000 + 7_999))
        assertTrue(turns.awaitingExpired(4_000 + 8_000))

        // Second turn reaches the turn ceiling (maxTurns = 2), so a finished reply falls
        // back to IDLE: the wake-word loop resumes instead of an endless conversation.
        turns.onUserConfirms(12_500)
        assertEquals(ConversationState.LISTENING, turns.state)
        turns.onSpeakingFinished(15_000)
        assertEquals(ConversationState.IDLE, turns.state)
        assertFalse(turns.conversationActive)
    }

    @Test
    fun bargeInTransitionsStraightBackToListening() {
        val turns = TurnTakingState()
        turns.onSpeakingStarted(1_000)
        assertEquals(ConversationState.SPEAKING, turns.state)
        assertEquals(ConversationState.LISTENING, turns.onBargeIn(2_000))
        assertTrue(turns.conversationActive)
    }

    @Test
    fun waitingForTheNextTurnAfterSpeechIsBounded() {
        val turns = TurnTakingState(awaitingGraceMs = 5_000L)
        turns.onSpeakingFinished(10_000)
        assertEquals(ConversationState.AWAITING, turns.state)
        // Still awaiting inside the grace window: a new user turn stays active.
        turns.onUserConfirms(12_000)
        assertEquals(ConversationState.LISTENING, turns.state)
        // And a fresh reply ends again into AWAITING, not IDLE.
        turns.onSpeakingFinished(14_000)
        assertEquals(ConversationState.AWAITING, turns.state)
    }
}
