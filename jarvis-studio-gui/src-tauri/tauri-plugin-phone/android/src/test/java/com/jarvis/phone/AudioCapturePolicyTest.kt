package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class AudioCapturePolicyTest {
    private fun tone(amplitude: Int, size: Int = 1280, phase: Int = 0) = ShortArray(size) { i ->
        (amplitude * sin(2.0 * PI * (i + phase) / 40.0)).toInt().toShort()
    }

    @Test fun prerollRingContainsActualSamplesInChronologicalOrder() {
        val ring = CapturePreRollBuffer(6)
        ring.add(shortArrayOf(1, 2, 3, 4))
        assertTrue(ring.snapshot().contentEquals(shortArrayOf(1, 2, 3, 4)))
        ring.add(shortArrayOf(5, 6, 7, 8))
        assertTrue(ring.snapshot().contentEquals(shortArrayOf(3, 4, 5, 6, 7, 8)))
    }

    @Test fun adaptiveVADRejectsQuietRoomButAcceptsSoftSpeechAfterCalibration() {
        val vad = AudioCaptureVad()
        repeat(8) { assertFalse(vad.accept(tone(60))) }
        assertFalse(vad.accept(tone(150)))
        assertFalse(vad.accept(tone(150)))
        assertTrue(vad.speechStarted)
    }

    @Test fun endpointRequiresOneAndAHalfSecondsOfTrailingSilenceAndToleratesShortPause() {
        val vad = AudioCaptureVad()
        repeat(8) { vad.accept(tone(30)) }
        vad.accept(tone(900)); vad.accept(tone(900))
        assertTrue(vad.speechStarted)
        repeat(12) { assertFalse(vad.accept(tone(0))) } // 960 ms pause
        assertFalse(vad.ended)
        // 1.5 s endpoint: 19 silent frames of 80 ms (1520 ms); 18 frames (1440 ms) must not end it.
        repeat(7) { if (it < 6) assertFalse(vad.accept(tone(0))) else assertTrue(vad.accept(tone(0))) }
        assertTrue(vad.ended)
        assertEquals(1_520L, vad.trailingSilenceMillis())
    }

    @Test fun maxDurationClosesEvenWhenSpeechContinues() {
        val vad = AudioCaptureVad(maxDurationMs = 1_000L)
        repeat(8) { vad.accept(tone(50)) }
        vad.accept(tone(1_000)); vad.accept(tone(1_000))
        assertFalse(vad.accept(tone(1_000)))
        assertFalse(vad.accept(tone(1_000)))
        assertTrue(vad.accept(tone(1_000)))
        assertTrue(vad.ended)
    }
}
