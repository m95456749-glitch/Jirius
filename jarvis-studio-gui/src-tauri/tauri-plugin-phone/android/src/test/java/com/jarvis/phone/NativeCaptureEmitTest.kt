package com.jarvis.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplication
import java.util.concurrent.CopyOnWriteArrayList

/**
 * NEX-M7-04 (M7-03b): diagnostic emits from the REAL NativeAudioCapture. Only the AudioRecord boundary is
 * faked (FakeMic). Assertions cover event order, once-only events, and that emits do not change the
 * finish outcome. Events carry state, reasons and counts only: no PCM, transcript or payload.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [FakeAudioRecordShadow::class])
class NativeCaptureEmitTest {
    private data class Ev(val stage: String, val id: String, val status: String, val reason: String, val bytes: Int)
    private data class Finish(val id: String, val error: String, val speech: Boolean)

    private val events = CopyOnWriteArrayList<Ev>()
    private val finishes = CopyOnWriteArrayList<Finish>()
    private val emit: (String, String, String, String, Long, Int) -> Unit = { stage, id, status, reason, _, bytes ->
        events.add(Ev(stage, id, status, reason, bytes))
    }
    private val sink: (String, String, Boolean, ByteArray?) -> Unit = { id, error, speech, _ ->
        finishes.add(Finish(id, error, speech))
    }

    @Before
    fun setUp() {
        FakeMic.reset()
        ShadowApplication.getInstance().grantPermissions("android.permission.RECORD_AUDIO")
    }

    /** Every capture this class starts is cancelled here, so a failed assertion cannot leak a reader thread into the next test. */
    private val started = CopyOnWriteArrayList<Pair<NativeAudioCapture, String>>()
    private fun track(capture: NativeAudioCapture, id: String): NativeAudioCapture { started.add(capture to id); return capture }

    @After
    fun tearDown() {
        for ((capture, id) in started) runCatching { capture.cancel(id) }
        started.clear()
        FakeMic.reset()
    }

    private fun stagesFor(id: String) = events.filter { it.id == id }.map { it.stage }

    private fun awaitTrue(timeoutMs: Long, cond: () -> Boolean): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            if (cond()) return true
            Thread.sleep(10)
        }
        return cond()
    }

    @Test
    fun startupFailureEmitsOrderedEventsAndOneCaptureError() {
        FakeMic.startFailures = 1
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "emit-busy-1")
        runCatching { capture.start("emit-busy-1") }
        assertEquals(
            listOf(
                "CAPTURE_REQUESTED", "AUDIORECORD_CREATE_START", "AUDIORECORD_CREATE_END",
                "AUDIORECORD_INITIALIZED", "START_RECORDING_START", "START_RECORDING_END", "CAPTURE_ERROR",
            ),
            stagesFor("emit-busy-1"),
        )
        assertEquals("START_RECORDING_END must be an error with a sanitized reason", "start_recording_failed",
            events.first { it.stage == "START_RECORDING_END" }.reason)
        assertEquals("startup failure must still be reported exactly once", 1, finishes.count { it.id == "emit-busy-1" })
    }

    @Test
    fun uninitializedAudioRecordEmitsInitErrorNotInitialized() {
        FakeMic.initFailures = 1
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "emit-init-1")
        runCatching { capture.start("emit-init-1") }
        val stages = stagesFor("emit-init-1")
        assertTrue("init error must be emitted", stages.contains("AUDIORECORD_INIT_ERROR"))
        assertTrue("success init event must not be emitted", !stages.contains("AUDIORECORD_INITIALIZED"))
        assertTrue("no start_recording event may follow a failed init", !stages.contains("START_RECORDING_START"))
    }

    @Test
    fun cancelEmitsCancelledAndReaderStoppedOnceAndNoDuplicateRequest() {
        FakeMic.neverDeliverFrames = true
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "emit-cancel-1")
        capture.start("emit-cancel-1")
        val second = runCatching { capture.start("emit-cancel-2") }.exceptionOrNull()
        assertNotNull("a second start while active must be refused", second)
        assertEquals("refused start must not emit CAPTURE_REQUESTED", 0, stagesFor("emit-cancel-2").size)
        capture.cancel("emit-cancel-1")
        assertTrue(awaitTrue(2_000) { stagesFor("emit-cancel-1").contains("READER_STOPPED") })
        val stages = stagesFor("emit-cancel-1")
        assertEquals("CAPTURE_CANCELLED must be emitted once", 1, stages.count { it == "CAPTURE_CANCELLED" })
        assertEquals("READER_STOPPED must be emitted once", 1, stages.count { it == "READER_STOPPED" })
        assertEquals("cancel must not report a second finish", 1, finishes.count { it.id == "emit-cancel-1" })
    }

    @Test
    fun speechCaptureEmitsOnsetFirstFrameAndWavOnceWithByteCount() {
        // The VAD calibrates on the first frames with rms > 0 (AudioCaptureVad), so a quiet room-noise lead-in
        // must come first. A digital zero would never calibrate and would learn the tone as the floor.
        val origin = System.nanoTime()
        FakeMic.sampleFn = { t ->
            val rel = t - origin
            if (rel < 1_200_000_000L) 0.01 * Math.sin(2 * Math.PI * 97.0 * rel / 1e9)
            else 0.4 * Math.sin(2 * Math.PI * 300.0 * rel / 1e9)
        }
        FakeMic.sampleBaseNs = origin
        val capture = track(NativeAudioCapture(onFinished = sink, emit = emit), "emit-speech-1")
        capture.start("emit-speech-1")
        try {
            assertTrue(awaitTrue(5_000) { stagesFor("emit-speech-1").contains("FIRST_PCM_FRAME") })
            assertTrue(awaitTrue(8_000) { stagesFor("emit-speech-1").contains("SPEECH_STARTED") })
        } finally {
            runCatching { capture.stop("emit-speech-1") }
        }
        assertTrue(awaitTrue(5_000) { stagesFor("emit-speech-1").contains("WAV_READY") })
        val stages = stagesFor("emit-speech-1")
        assertEquals("first PCM is emitted once, never per frame", 1, stages.count { it == "FIRST_PCM_FRAME" })
        assertEquals("speech onset is emitted once", 1, stages.count { it == "SPEECH_STARTED" })
        assertTrue("stop request must precede WAV_READY", stages.indexOf("STOP_REQUESTED") < stages.indexOf("WAV_READY"))
        val wav = events.first { it.stage == "WAV_READY" && it.id == "emit-speech-1" }
        assertTrue("WAV_READY must carry a positive byte count", wav.bytes > 44)
        assertEquals("exactly one finish for the speech capture", 1, finishes.count { it.id == "emit-speech-1" })
    }

    @Test
    fun emitHookDoesNotChangeFinishOutcome() {
        FakeMic.startFailures = 1
        val withEmit = track(NativeAudioCapture(onFinished = sink, emit = emit), "emit-same-a")
        val errWith = runCatching { withEmit.start("emit-same-a") }.exceptionOrNull()?.message
        val withoutEmit = track(NativeAudioCapture(onFinished = sink), "emit-same-b")
        FakeMic.startFailures = 1
        val errWithout = runCatching { withoutEmit.start("emit-same-b") }.exceptionOrNull()?.message
        assertEquals("the emit hook must not change the thrown startup error", errWithout, errWith)
        assertEquals(finishes.first { it.id == "emit-same-a" }.error, finishes.first { it.id == "emit-same-b" }.error)
    }

    @Test
    fun attemptIdsAreSanitizedToTheSinkFormat() {
        assertEquals("abc_DEF-1", safeAttemptId("abc_DEF-1"))
        val hostile = "x:\n/very long " + "a".repeat(60)
        val safe = safeAttemptId(hostile)
        assertTrue(safe.matches(Regex("^[0-9A-Za-z_-]{1,40}$")))
        assertTrue("hostile id must not survive verbatim", safe != hostile)
    }
}
