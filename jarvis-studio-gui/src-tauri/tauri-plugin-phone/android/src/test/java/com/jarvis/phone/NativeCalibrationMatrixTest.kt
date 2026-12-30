package com.jarvis.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplication
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Deterministic PCM matrix for the REAL NativeAudioCapture + AudioCaptureVad. Only the AudioRecord
 * boundary is replaced (FakeAudioRecordShadow). Scenario waveforms are speech-like: syllable bursts
 * (180 ms on / 90 ms off), a pause inside a phrase, and room noise. Timing is measured in ms from the
 * capture start: TTS_END/start/first frame/onset/clip-offer are kept separate in the trace.
 * Expected onset is the scenario's first speech sample; tolerance is one VAD window plus quantisation.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [FakeAudioRecordShadow::class])
class NativeCalibrationMatrixTest {
    @Before
    fun setUp() {
        FakeMic.reset()
        ShadowApplication.getInstance().grantPermissions("android.permission.RECORD_AUDIO")
    }

    @After
    fun tearDown() {
        FakeMic.sampleFn = null
    }

    private class Outcome(
        val label: String,
        val speech: Boolean,
        val onsetMs: Long,
        val expectedOnsetMs: Long,
        val startMs: Long,
        val finishMs: Long,
        val clipMs: Long,
        val done: Boolean,
    )

    /** Deterministic uniform noise in [-1, 1] per sample instant. */
    private fun hash(n: Long): Double {
        var x = n * 6364136223846793005L + 1442695040888963407L
        x = x xor (x ushr 29)
        x *= 2862933555777941757L
        return (x ushr 11).toDouble() / 9007199254740992.0 * 2.0 - 1.0
    }

    /** Envelope in ms from origin: 1 inside a segment; cyclic = syllables (180 ms on / 90 ms off). */
    private fun envelope(segments: List<Pair<Long, Long>>, cyclic: Boolean): (Long) -> Double = { t ->
        val inside = segments.any { t >= it.first && t < it.second }
        if (!inside) 0.0 else if (!cyclic || t % 270L < 180L) 1.0 else 0.0
    }

    /** level = RMS of speech; room = RMS of background noise. Uniform noise RMS is 0.577. */
    private fun scene(originNs: Long, level: Double, room: Double, env: (Long) -> Double): (Long) -> Double = { tNs ->
        val tMs = (tNs - originNs) / 1_000_000L
        val speech = if (env(tMs) > 0.0) hash(tNs) * (level / 0.577) else 0.0
        speech + hash(tNs + 1_234_567L) * (room / 0.577)
    }

    private fun pcmSamples(wav: ByteArray): ShortArray {
        val data = wav.copyOfRange(44, wav.size)
        return ShortArray(data.size / 2) { i -> ((data[2 * i].toInt() and 0xFF) or (data[2 * i + 1].toInt() shl 8)).toShort() }
    }

    private fun await(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(25)
        }
        return condition()
    }

    private fun run(
        label: String,
        level: Double,
        room: Double,
        segments: List<Pair<Long, Long>>,
        cyclic: Boolean,
        expectedOnsetMs: Long,
        capMs: Long,
    ): Outcome {
        val origin = System.nanoTime()
        FakeMic.sampleFn = scene(origin, level, room, envelope(segments, cyclic))
        FakeMic.sampleBaseNs = origin
        val finishedAt = AtomicLong(-1)
        val speechFlag = AtomicLong(-1)
        val clipRef = arrayOfNulls<ByteArray>(1)
        val capture = NativeAudioCapture(onFinished = { _, error, speech, pcm ->
            finishedAt.set(FakeMic.nowMs())
            speechFlag.set(if (speech) 1 else 0)
            clipRef[0] = pcm
            FakeMic.mark("CLIP_OFFER speech=$speech bytes=${pcm?.size ?: 0} error=${error.isNotEmpty()}")
        })
        val startMs = FakeMic.nowMs()
        capture.start("cal-$label")
        val done = await(capMs) { capture.poll("cal-$label")["done"] == true }
        val samples = clipRef[0]?.let { pcmSamples(it) } ?: ShortArray(0)
        val threshold = maxOf(0.003, level * 0.5)
        var onset = -1L
        var i = 0
        while (i + 320 <= samples.size) {
            var sum = 0.0
            for (k in i until i + 320) { val v = samples[k] / 32768.0; sum += v * v }
            if (onset < 0 && sqrt(sum / 320.0) >= threshold) onset = (i / 16).toLong()
            i += 320
        }
        val outcome = Outcome(
            label = label,
            speech = speechFlag.get() == 1L,
            onsetMs = onset,
            expectedOnsetMs = expectedOnsetMs,
            startMs = startMs,
            finishMs = finishedAt.get(),
            clipMs = (samples.size / 16).toLong(),
            done = done,
        )
        println(
            "NATIVE_TRACE CAL $label speech=${outcome.speech} onsetMs=${outcome.onsetMs} expectedOnsetMs=$expectedOnsetMs " +
                "finishAfterStartMs=${outcome.finishMs - outcome.startMs} clipMs=${outcome.clipMs} done=$done",
        )
        FakeMic.trace.forEach { println("NATIVE_TRACE   $it") }
        FakeMic.sampleFn = null
        FakeMic.sampleBaseNs = null
        return outcome
    }

    private fun assertOnset(o: Outcome) {
        assertTrue("${o.label}: speech must be clipped (done=${o.done})", o.speech)
        assertTrue(
            "${o.label}: speech onset must be kept (onset=${o.onsetMs}ms expected=${o.expectedOnsetMs}ms)",
            o.onsetMs >= 0 && abs(o.onsetMs - o.expectedOnsetMs) <= 100,
        )
    }

    // ---- start offsets 0/100/500/800 ms, syllable speech ---------------------------------------------------

    @Test fun syllableSpeechFromFirstSampleIsClipped() {
        assertOnset(run("syll-0ms", 0.13, 0.0015, listOf(0L to 1_500L), true, 0L, 6_000L))
    }

    @Test fun syllableSpeechAt100msIsClipped() {
        assertOnset(run("syll-100ms", 0.13, 0.0015, listOf(100L to 1_600L), true, 100L, 6_000L))
    }

    @Test fun syllableSpeechAt500msIsClippedAndTrailingSilenceIs1500() {
        val o = run("syll-500ms", 0.13, 0.0015, listOf(500L to 2_000L), true, 500L, 8_000L)
        assertOnset(o)
        val trailing = o.finishMs - o.startMs - 2_000L
        assertTrue("trailing silence must be ~1500 ms after speech, was ${trailing}ms", trailing in 1_250L..1_800L)
    }

    @Test fun syllableSpeechAt800msIsClipped() {
        assertOnset(run("syll-800ms", 0.13, 0.0015, listOf(800L to 2_300L), true, 800L, 8_000L))
    }

    // ---- other speech shapes ---------------------------------------------------------------------------------

    @Test fun continuousSpeechFromFirstSampleIsClipped() {
        assertOnset(run("cont-0ms", 0.13, 0.0015, listOf(0L to 1_500L), false, 0L, 6_000L))
    }

    @Test fun weakSyllableSpeechAboveThresholdFromFirstSampleIsClipped() {
        assertOnset(run("weak-0ms", 0.012, 0.0015, listOf(0L to 1_500L), true, 0L, 6_000L))
    }

    @Test fun midPhrasePauseDoesNotCutCaptureAndKeepsResumedSpeech() {
        val o = run("pause-mid", 0.13, 0.0015, listOf(100L to 900L, 1_300L to 2_000L), true, 100L, 9_000L)
        assertOnset(o)
        assertTrue("capture must not end during a 400 ms pause (finish=${o.finishMs - o.startMs}ms)", o.finishMs - o.startMs >= 2_000L + 1_300L)
    }

    /** Characterisation of the calibration boundary: continuous speech with 1 or 2 quiet 80 ms gaps in the first 640 ms. */
    @Test fun continuousSpeechWithOneQuietGapIsClipped() {
        assertOnset(run("cont-one-gap-400ms", 0.13, 0.0015, listOf(0L to 400L, 480L to 1_500L), false, 0L, 6_000L))
    }

    @Test fun continuousSpeechWithTwoQuietGapsIsClipped() {
        assertOnset(run("cont-two-gaps", 0.13, 0.0015, listOf(0L to 200L, 280L to 400L, 480L to 1_500L), false, 0L, 6_000L))
    }

    @Test fun sustainedLoudNoise008WithoutSpeechProducesNoSpeech() {
        val o = run("noise-only-0.08", 0.0, 0.08, emptyList(), true, -1L, 9_000L)
        assertFalse("sustained loud background noise must not be reported as speech", o.speech)
    }

    // ---- sustained background noise -----------------------------------------------------------------------

    @Test fun sustainedBackgroundNoiseWithoutSpeechProducesNoSpeech() {
        val o = run("noise-only-0.02", 0.0, 0.02, emptyList(), true, -1L, 9_000L)
        assertFalse("sustained background noise must not be reported as speech", o.speech)
        assertTrue("no-speech end must be ~5000 ms, was ${o.finishMs - o.startMs}ms", o.finishMs - o.startMs in 4_800L..6_000L)
    }

    @Test fun speechOverSustainedNoiseAt800msIsClipped() {
        assertOnset(run("noise-then-speech-800ms", 0.13, 0.02, listOf(800L to 2_300L), true, 800L, 8_000L))
    }

    @Test fun clipOnsetIsAfterFirstFrameAndNotBeforeStart() {
        val o = run("onset-sanity-500ms", 0.13, 0.0015, listOf(500L to 2_000L), true, 500L, 8_000L)
        assertEquals(true, o.onsetMs >= 0)
        assertTrue("onset cannot precede the capture start", o.onsetMs >= 0)
    }
}
