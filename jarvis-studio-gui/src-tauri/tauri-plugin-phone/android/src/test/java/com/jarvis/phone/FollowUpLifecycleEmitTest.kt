package com.jarvis.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplication
import java.util.concurrent.CopyOnWriteArrayList

/**
 * NEX-M7-05 step 4: follow-up lifecycle emits from the REAL NativeAudioCapture (only the AudioRecord
 * boundary is faked). Covers order, once-only events, startup failure, cancel, idle, and that a
 * manual capture emits no follow-up events. Events carry stages and fixed reasons only.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [FakeAudioRecordShadow::class])
class FollowUpLifecycleEmitTest {
    private data class Ev(val stage: String, val id: String, val status: String, val reason: String)
    private data class Finish(val id: String)

    private val events = CopyOnWriteArrayList<Ev>()
    private val finishes = CopyOnWriteArrayList<Finish>()
    private val emit: (String, String, String, String, Long, Int) -> Unit = { stage, id, status, reason, _, _ ->
        events.add(Ev(stage, id, status, reason))
    }
    private val sink: (String, String, Boolean, ByteArray?) -> Unit = { id, _, _, _ -> finishes.add(Finish(id)) }

    @Before
    fun setUp() {
        FakeMic.reset()
        ShadowApplication.getInstance().grantPermissions("android.permission.RECORD_AUDIO")
    }

    private val started = CopyOnWriteArrayList<Pair<NativeAudioCapture, String>>()
    private fun track(capture: NativeAudioCapture, id: String): NativeAudioCapture { started.add(capture to id); return capture }

    @After
    fun tearDown() {
        for ((capture, id) in started) runCatching { capture.cancel(id) }
        started.clear()
        FakeMic.reset()
    }

    private fun stagesFor(id: String) = events.filter { it.id == id }.map { it.stage }
    private fun resultFor(id: String) = events.filter { it.id == id && it.stage == "FOLLOW_UP_RESULT" }

    private fun awaitTrue(timeoutMs: Long, cond: () -> Boolean): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            if (cond()) return true
            Thread.sleep(10)
        }
        return cond()
    }

    /** Speech after a quiet lead-in, so the VAD calibrates (same shape as the capture emit test). */
    private fun speechFrames() {
        val origin = System.nanoTime()
        FakeMic.sampleFn = { t ->
            val rel = t - origin
            if (rel < 1_200_000_000L) 0.01 * Math.sin(2 * Math.PI * 97.0 * rel / 1e9)
            else 0.4 * Math.sin(2 * Math.PI * 300.0 * rel / 1e9)
        }
        FakeMic.sampleBaseNs = origin
    }

    @Test
    fun followUpEmitsRequestedReadyFirstFrameAndCapturedResultInOrder() {
        speechFrames()
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "fu-ok")
        capture.start("fu-ok", source = "follow_up")
        try {
            assertTrue(awaitTrue(5_000) { stagesFor("fu-ok").contains("FOLLOW_UP_READY") })
            // Stop only after speech onset, so the follow-up holds a WAV ("captured"), as the speech test does.
            assertTrue(awaitTrue(8_000) { stagesFor("fu-ok").contains("SPEECH_STARTED") })
        } finally {
            runCatching { capture.stop("fu-ok") }
        }
        assertTrue(awaitTrue(5_000) { stagesFor("fu-ok").contains("FOLLOW_UP_RESULT") })
        val stages = stagesFor("fu-ok")
        assertEquals("FOLLOW_UP_READY must be emitted once", 1, stages.count { it == "FOLLOW_UP_READY" })
        assertEquals("FOLLOW_UP_RESULT must be emitted once", 1, stages.count { it == "FOLLOW_UP_RESULT" })
        assertTrue("requested precedes READY", stages.indexOf("FOLLOW_UP_REQUESTED") < stages.indexOf("FOLLOW_UP_READY"))
        assertTrue("READY precedes the result", stages.indexOf("FOLLOW_UP_READY") < stages.indexOf("FOLLOW_UP_RESULT"))
        assertEquals("captured", resultFor("fu-ok").single().reason)
    }

    @Test
    fun followUpWithNoFramesEmitsNoReadyAndIdleAfterStop() {
        FakeMic.neverDeliverFrames = true
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "fu-idle")
        capture.start("fu-idle", source = "follow_up")
        runCatching { capture.stop("fu-idle") }
        assertTrue(awaitTrue(3_000) { resultFor("fu-idle").isNotEmpty() })
        assertTrue("READY needs a real PCM read; none happened", !stagesFor("fu-idle").contains("FOLLOW_UP_READY"))
        assertEquals("idle", resultFor("fu-idle").single().reason)
    }

    @Test
    fun cancelledFollowUpReportsCancelledNotIdle() {
        FakeMic.neverDeliverFrames = true
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "fu-cancel")
        capture.start("fu-cancel", source = "follow_up")
        capture.cancel("fu-cancel")
        assertTrue(awaitTrue(3_000) { resultFor("fu-cancel").isNotEmpty() })
        assertEquals("cancelled", resultFor("fu-cancel").single().reason)
    }

    @Test
    fun startupFailureReportsOneFollowUpErrorAndNoReady() {
        FakeMic.startFailures = 1
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "fu-fail")
        runCatching { capture.start("fu-fail", source = "follow_up") }
        assertEquals("one error result", listOf("start_failed"), resultFor("fu-fail").map { it.reason })
        assertTrue(!stagesFor("fu-fail").contains("FOLLOW_UP_READY"))
        assertEquals(1, finishes.count { it.id == "fu-fail" })
    }

    @Test
    fun manualCaptureEmitsNoFollowUpEvents() {
        speechFrames()
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "manual-1")
        capture.start("manual-1", source = "manual")
        try {
            assertTrue(awaitTrue(5_000) { stagesFor("manual-1").contains("FIRST_PCM_FRAME") })
        } finally {
            runCatching { capture.stop("manual-1") }
        }
        assertTrue(awaitTrue(5_000) { stagesFor("manual-1").contains("READER_STOPPED") })
        assertTrue("no follow-up stage for a manual capture", stagesFor("manual-1").none { it.startsWith("FOLLOW_UP") })
    }
}
