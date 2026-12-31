package com.jarvis.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplication
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Test-only follow-up timeline with the REAL WakeWordService (lease, rearm, standby) and the REAL
 * NativeAudioCapture (VAD, 5 s no-speech end). Only the AudioRecord boundary is faked (FakeMic).
 *
 * Timeline entries are "TL ..." marks and "SVC ..." service diagnostics, all stamped with ms from the
 * fake-mic origin. READY is the moment NativeAudioCapture.start() returns (recorder RECORDING);
 * first frame is the first PCM read; the native silence window counts samples from the first frame.
 *
 * NOT covered here (explicit boundary): PhonePlugin.audioCapture -> NativeAudioMicRecorder -> finishListen
 * (Tauri transport) and the JavaScript follow-up idle timer in useVoice.js. Lease calls are made through
 * the production private setCaptureLease, which stands in for the JS->native lease call.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [FakeAudioRecordShadow::class])
class NativeFollowUpContractTest {
    private val events = CopyOnWriteArrayList<String>()
    private lateinit var controller: ServiceController<WakeWordService>
    private lateinit var service: WakeWordService

    private class Result(
        val done: Boolean,
        val speech: Boolean,
        val onsetFromFirstFrameMs: Long,
        val finishFromFirstFrameMs: Long,
        val clipMs: Long,
    )

    private val originalEngineFactory = WakeWordService.wakeEngineFactory

    @Before
    fun setUp() {
        FakeMic.reset()
        WakeWordService.wakeEngineFactory = { FakeWakeEngine(it) }
        ShadowApplication.getInstance().grantPermissions("android.permission.RECORD_AUDIO")
        WakeWordService.diagnosticEventSink = { stage, _, status, reason, _, _, _, _, _ ->
            events.add("$stage/$status/$reason")
            FakeMic.mark("SVC $stage/$status/$reason")
        }
        controller = Robolectric.buildService(WakeWordService::class.java)
        service = controller.create().get()
    }

    @After
    fun tearDown() {
        WakeWordService.wakeEngineFactory = originalEngineFactory
        WakeWordService.diagnosticEventSink = null
        FakeMic.sampleFn = null
        FakeMic.sampleBaseNs = null
        runCatching { controller.destroy() }
        MicrophoneOwnership.resetForTesting()
    }

    private fun setCaptureLease(active: Boolean) {
        val method = WakeWordService::class.java.getDeclaredMethod(
            "setCaptureLease", Boolean::class.javaPrimitiveType, Function0::class.java,
        ).apply { isAccessible = true }
        method.invoke(service, active, {} as () -> Unit)
    }

    private fun rearmExecuted() = events.count { it.startsWith("REARM_EXECUTED/") }
    private fun rearmErrors() = events.count { it.startsWith("REARM_ERROR/") }

    private fun await(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(10)
        }
        return condition()
    }

    private fun hash(n: Long): Double {
        var x = n * 6364136223846793005L + 1442695040888963407L
        x = x xor (x ushr 29)
        x *= 2862933555777941757L
        return (x ushr 11).toDouble() / 9007199254740992.0 * 2.0 - 1.0
    }

    /**
     * Speech syllables (180 ms on / 90 ms off, starting at speechFromMs) inside [speechFromMs, speechToMs),
     * relative to READY (sample clock base); room noise elsewhere. Continuous noise is NOT used: the
     * calibration matrix shows continuous noise from the first sample is a VAD-calibration boundary.
     */
    private fun scene(baseNs: Long, speechFromMs: Long, speechToMs: Long): (Long) -> Double = { tNs ->
        val tMs = (tNs - baseNs) / 1_000_000L
        val inWindow = tMs >= speechFromMs && tMs < speechToMs && ((tMs - speechFromMs) % 270L) < 180L
        val speech = if (inWindow) hash(tNs) * (0.13 / 0.577) else 0.0
        speech + hash(tNs + 1_234_567L) * (0.0015 / 0.577)
    }

    private fun pcmSamples(wav: ByteArray): ShortArray {
        val data = wav.copyOfRange(44, wav.size)
        return ShortArray(data.size / 2) { i -> ((data[2 * i].toInt() and 0xFF) or (data[2 * i + 1].toInt() shl 8)).toShort() }
    }

    /**
     * One follow-up: TTS_END -> lease -> native start (READY) -> first frame -> capture end -> lease release -> standby.
     * [firstFrameDelayMs] is the AudioRecord delay between RECORDING and the first PCM frame.
     */
    private fun followUp(id: String, firstFrameDelayMs: Long, speechFromMs: Long, speechToMs: Long): Result {
        FakeMic.firstFrameDelayMs = firstFrameDelayMs
        val base = System.nanoTime()
        FakeMic.sampleBaseNs = base
        FakeMic.sampleFn = scene(base, speechFromMs, speechToMs)
        WakeWordService.pauseForSpeech { }
        FakeMic.mark("TL TTS_END")
        WakeWordService.resumeAfterSpeech() // TTS audible end; rearm request must be blocked by the lease
        setCaptureLease(true)
        FakeMic.mark("TL LEASE_ON")
        val finishedAt = AtomicLong(-1)
        val speechFlag = AtomicLong(-1)
        val clipRef = arrayOfNulls<ByteArray>(1)
        val capture = NativeAudioCapture(onFinished = { _, error, speech, pcm ->
            finishedAt.set(FakeMic.nowMs())
            speechFlag.set(if (speech) 1 else 0)
            clipRef[0] = pcm
            FakeMic.mark("TL CLIP_OFFER speech=$speech error=${error.isNotEmpty()} bytes=${pcm?.size ?: 0}")
        })
        FakeMic.mark("TL NATIVE_START_CALL")
        capture.start(id)
        FakeMic.mark("TL READY (start returned)")
        val done = await(9_000) { capture.poll(id)["done"] == true }
        val firstFrame = FakeMic.trace.firstOrNull { it.endsWith("AR_FIRST_FRAME") }
            ?.substringBefore("ms")?.toLongOrNull() ?: -1L
        val samples = clipRef[0]?.let { pcmSamples(it) } ?: ShortArray(0)
        var onset = -1L
        var i = 0
        val threshold = maxOf(0.003, 0.13 * 0.5)
        while (i + 320 <= samples.size) {
            var sum = 0.0
            for (k in i until i + 320) { val v = samples[k] / 32768.0; sum += v * v }
            if (onset < 0 && sqrt(sum / 320.0) >= threshold) onset = (i / 16).toLong()
            i += 320
        }
        val finish = finishedAt.get()
        return Result(
            done = done,
            speech = speechFlag.get() == 1L,
            onsetFromFirstFrameMs = onset,
            finishFromFirstFrameMs = if (finish < 0 || firstFrame < 0) -1L else finish - firstFrame,
            clipMs = (samples.size / 16).toLong(),
        )
    }

    private fun dumpTimeline(label: String) {
        println("NATIVE_TRACE TL $label timeline:")
        FakeMic.trace.forEach { println("NATIVE_TRACE TL   $it") }
    }

    /** Lease release (JS setVoiceCaptureLease(false) stand-in) and standby return: exactly one rearm. */
    private fun releaseAndAwaitStandby(label: String, rearmBefore: Int) {
        FakeMic.mark("TL LEASE_OFF")
        setCaptureLease(false)
        val returned = await(5_000) { !WakeWordService.isPausedForSpeech && rearmExecuted() > rearmBefore }
        FakeMic.mark("TL STANDBY_RETURNED=$returned")
        assertTrue("$label: wake standby must return after lease release", returned)
        assertEquals("$label: exactly one rearm for this follow-up", rearmBefore + 1, rearmExecuted())
        assertEquals("$label: no rearm errors", 0, rearmErrors())
        dumpTimeline(label)
    }

    @Test
    fun silenceAfterReadyEndsAtFiveSecondsFromFirstFrameAndRearmsOnce() {
        val before = rearmExecuted()
        val r = followUp("ct-silence", firstFrameDelayMs = 300L, speechFromMs = 0L, speechToMs = 0L)
        assertTrue("capture must end on native silence", r.done)
        assertFalse("no speech must be offered", r.speech)
        assertTrue(
            "native 5 s window must count from first frame, got ${r.finishFromFirstFrameMs} ms",
            r.finishFromFirstFrameMs in 4_800L..6_000L,
        )
        releaseAndAwaitStandby("silence-after-ready", before)
    }

    @Test
    fun speechExactlyAtReadyIsClipped() {
        val before = rearmExecuted()
        val r = followUp("ct-ready", firstFrameDelayMs = 0L, speechFromMs = 0L, speechToMs = 1_000L)
        assertTrue("capture must end", r.done)
        assertTrue("speech starting at READY must reach a clip", r.speech)
        assertTrue("clip onset must be near READY, was ${r.onsetFromFirstFrameMs} ms", abs(r.onsetFromFirstFrameMs) <= 100L)
        releaseAndAwaitStandby("speech-at-ready", before)
    }

    /** A0 with the READY-contract syllabic stimulus (same scene as speechExactlyAtReadyIsClipped), at 0/100/500 ms
     *  after TTS_END (the capture starts at TTS_END here: startAfterTtsMs ~1). Onset is read from the WAV clip itself.
     *  The stationary-tone matrix case (calibration characterisation) is kept separately and is NOT replaced by this. */
    @Test
    fun followUpSyllabicAfterTtsEndAt0_100_500msIsClippedWithOnsetNearSpeechStart() {
        val report = mutableListOf<String>()
        for (delayMs in listOf(0L, 100L, 500L)) {
            FakeMic.reset()
            events.clear()
            val before = rearmExecuted()
            val r = followUp("sy-$delayMs", firstFrameDelayMs = 0L, speechFromMs = delayMs, speechToMs = delayMs + 1_000L)
            report += "A$delayMs done=${r.done} speech=${r.speech} onsetMs=${r.onsetFromFirstFrameMs} clipMs=${r.clipMs}"
            assertTrue("A$delayMs: capture must end (${report.last()})", r.done)
            assertTrue("A$delayMs: syllabic speech after TTS_END must reach a clip (${report.last()})", r.speech)
            assertTrue(
                "A$delayMs: clip onset must be near speech start (${report.last()})",
                abs(r.onsetFromFirstFrameMs - delayMs) <= 100L,
            )
            releaseAndAwaitStandby("sy-$delayMs", before)
        }
        println("NATIVE_TRACE SYLLABIC-A ${report.joinToString(" | ")}")
    }

    /** Noise-only control for the same path: room noise only must not be reported as speech and must end cleanly. */
    @Test
    fun followUpNoiseOnlyAfterTtsEndIsNotSpeechAndEndsCleanly() {
        FakeMic.reset()
        events.clear()
        val before = rearmExecuted()
        val r = followUp("sy-noise", firstFrameDelayMs = 0L, speechFromMs = 5_000L, speechToMs = 5_000L)
        assertTrue("noise-only capture must end", r.done)
        assertFalse("room noise must not be reported as speech (clipMs=${r.clipMs})", r.speech)
        releaseAndAwaitStandby("sy-noise", before)
    }

    @Test
    fun speechStartingBeforeFirstFrameIsCapturedFromFirstFrame() {
        val before = rearmExecuted()
        // Speech starts 100 ms before READY and ends 900 ms after READY; first frame arrives 300 ms after READY.
        val r = followUp("ct-before", firstFrameDelayMs = 300L, speechFromMs = -100L, speechToMs = 900L)
        assertTrue("capture must end", r.done)
        assertTrue("speech that continues past the first frame must reach a clip", r.speech)
        println("NATIVE_TRACE TL measured onset-from-first-frame=${r.onsetFromFirstFrameMs}ms clip=${r.clipMs}ms (pre-first-frame audio is not captured by AudioRecord)")
        releaseAndAwaitStandby("speech-before-first-frame", before)
    }

    @Test
    fun speechStartingAfterReadyBeforeFirstFrameIsCapturedFromFirstFrame() {
        val before = rearmExecuted()
        val r = followUp("ct-after", firstFrameDelayMs = 300L, speechFromMs = 150L, speechToMs = 1_150L)
        assertTrue("capture must end", r.done)
        assertTrue("speech continuing past the first frame must reach a clip", r.speech)
        println("NATIVE_TRACE TL measured onset-from-first-frame=${r.onsetFromFirstFrameMs}ms clip=${r.clipMs}ms")
        releaseAndAwaitStandby("speech-after-ready-before-first-frame", before)
    }

    /** Live onset: poll must report speech already detected by the VAD while the capture is still running,
     *  so the WebView follow-up timer can tell an utterance in progress from silence. Test-only. */
    @Test
    fun speechStartedIsVisibleToPollWhileCaptureIsStillRunning() {
        FakeMic.firstFrameDelayMs = 0L
        val base = System.nanoTime()
        FakeMic.sampleBaseNs = base
        FakeMic.sampleFn = scene(base, 200L, 1_200L)
        val capture = NativeAudioCapture(onFinished = { _, _, _, _ -> })
        try {
            capture.start("ct-live-onset")
            val seen = await(5_000L) { capture.poll("ct-live-onset")["speechStarted"] == true }
            assertTrue("speech onset must be visible to poll before the capture finishes", seen)
            assertEquals("capture must still be running when the onset is visible", false, capture.poll("ct-live-onset")["done"])
        } finally {
            capture.cancel("ct-live-onset")
            FakeMic.sampleFn = null
        }
    }
}
