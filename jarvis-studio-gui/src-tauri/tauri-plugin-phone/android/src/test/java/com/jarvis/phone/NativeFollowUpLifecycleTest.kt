package com.jarvis.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplication
import org.robolectric.shadows.ShadowLog
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs

/**
 * Test-only validation of the REAL WakeWordService, the REAL NativeAudioCapture and the REAL AudioCaptureVad.
 * Only the Android AudioRecord hardware boundary is replaced (FakeAudioRecordShadow / FakeMic).
 * Production state is never written directly; ordering goes through the production companion API and the
 * production private lease/rearm functions (setCaptureLease, scheduleSpeechRearm) via reflection.
 * Not covered here: the JS bridge (PhonePlugin.audioCapture -> NativeAudioMicRecorder -> finishListen) and
 * the JS follow-up idle timer. The JVM boundary is NativeAudioCapture.onFinished.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [FakeAudioRecordShadow::class])
class NativeFollowUpLifecycleTest {
    private val events = CopyOnWriteArrayList<String>()
    private lateinit var controller: ServiceController<WakeWordService>
    private lateinit var service: WakeWordService

    private val originalEngineFactory = WakeWordService.wakeEngineFactory

    @Before
    fun setUp() {
        FakeMic.reset()
        WakeWordService.wakeEngineFactory = { FakeWakeEngine(it) }
        // Environment only: on a device this grant is made at install time.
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
        runCatching { controller.destroy() }
        MicrophoneOwnership.resetForTesting()
    }

    private fun flag(name: String): Boolean =
        WakeWordService::class.java.getDeclaredField(name).apply { isAccessible = true }.getBoolean(service)

    private fun setCaptureLease(active: Boolean) {
        val method = WakeWordService::class.java.getDeclaredMethod(
            "setCaptureLease", Boolean::class.javaPrimitiveType, Function0::class.java,
        ).apply { isAccessible = true }
        val released: () -> Unit = {}
        method.invoke(service, active, released)
    }

    /** Real AudioRecord start after the fake wake engine was created, from [fromTraceIndex] on.
     *  Polls: the wake job runs asynchronously after start() returns, and FakeMic.releaseDelayMs can delay AR_RECORDING. */
    private fun assertMicStartedAfterEngine(label: String, fromTraceIndex: Int) {
        val ok = await(5_000) {
            val slice = FakeMic.trace.drop(fromTraceIndex)
            slice.indices.any { i ->
                slice[i].endsWith("WAKE_ENGINE_CREATED") && slice.drop(i + 1).any { it.endsWith("AR_RECORDING") }
            }
        }
        assertTrue("$label: AR_RECORDING must follow WAKE_ENGINE_CREATED (model init -> mic)", ok)
    }

    private fun rearmCount() = events.count { it.startsWith("REARM_EXECUTED/") }
    private fun rearmErrors() = events.count { it.startsWith("REARM_ERROR/") }

    private fun snap(label: String) {
        println(
            "NATIVE_TRACE $label t=${FakeMic.nowMs()}ms pausedForSpeech=${WakeWordService.isPausedForSpeech} " +
                "speechActive=${flag("speechActive")} captureActive=${flag("captureActive")} " +
                "dormant=${MicrophoneOwnership.dormant()} busy=${MicrophoneOwnership.busy()} " +
                "rearmExecuted=${rearmCount()} rearmErrors=${rearmErrors()}",
        )
    }

    private fun dumpMicTrace(label: String) {
        println("NATIVE_TRACE $label mic-events:")
        FakeMic.trace.forEach { println("NATIVE_TRACE   $it") }
        ShadowLog.getLogs()
            .filter { it.msg.contains("REARM") || it.msg.contains("start() failed") || it.msg.contains("unavailable") || it.msg.contains("Persian") || it.msg.contains("decoder") || it.msg.contains("model") }
            .forEach { println("NATIVE_TRACE log[${it.tag}] ${it.msg.take(200)}") }
    }

    private fun await(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(25)
        }
        return condition()
    }

    private fun pcmSamples(wav: ByteArray): ShortArray {
        val data = wav.copyOfRange(44, wav.size)
        return ShortArray(data.size / 2) { i -> ((data[2 * i].toInt() and 0xFF) or (data[2 * i + 1].toInt() shl 8)).toShort() }
    }

    // ---- follow-up: TTS end -> lease -> native start -> READY -> first frame -> clip -------------------------

    @Test
    fun followUpSpeechAfterTtsEndIsClippedWithOnsetAt0_100_500ms() {
        // 800 ms is a control: speech starts after the 8-frame VAD calibration window.
        val outcomes = mutableListOf<String>()
        val failures = mutableListOf<String>()
        for (delayMs in listOf(0L, 100L, 500L, 800L)) {
            FakeMic.reset()
            events.clear()
            WakeWordService.pauseForSpeech { } // TTS starts
            WakeWordService.resumeAfterSpeech() // TTS playback ended
            val ttsEndMs = FakeMic.nowMs()
            FakeMic.mark("TTS_END")
            FakeMic.speechWindow(System.nanoTime() + delayMs * 1_000_000L, 1_500L)
            setCaptureLease(true)
            FakeMic.mark("LEASE_ON")
            val clipSpeech = AtomicLong(-1)
            var clip: ByteArray? = null
            val capture = NativeAudioCapture(onFinished = { _, error, speech, pcm ->
                FakeMic.mark("CLIP_OFFER speech=$speech bytes=${pcm?.size ?: 0} error=${error.isNotEmpty()}")
                clipSpeech.set(if (speech) 1 else 0)
                clip = pcm
            })
            val startMs = FakeMic.nowMs()
            assertEquals(true, capture.start("fu-$delayMs")["ok"])
            val done = await(15_000) { capture.poll("fu-$delayMs")["done"] == true }
            setCaptureLease(false)
            FakeMic.mark("LEASE_OFF")
            snap("A$delayMs-after")
            dumpMicTrace("A$delayMs")
            val onset = clip?.let { pcmSamples(it).indexOfFirst { s -> abs(s.toInt()) > 4_000 } } ?: -1
            val outcome = "A$delayMs done=$done speech=${clipSpeech.get() == 1L} onsetMs=${if (onset >= 0) onset * 1000 / FakeMic.RATE else -1} startAfterTtsMs=${startMs - ttsEndMs}"
            outcomes += outcome
            println("NATIVE_TRACE $outcome")
            if (!done) failures += "A$delayMs: capture did not finish"
            if (startMs < ttsEndMs) failures += "A$delayMs: capture started before TTS end"
            if (clipSpeech.get() != 1L) failures += "A$delayMs: speech not clipped"
            else if (onset < 0 || onset > (delayMs + 400) * 16) failures += "A$delayMs: onset missing or clipped (onset=$onset)"
        }
        println("NATIVE_TRACE A-matrix ${outcomes.joinToString(" | ")}")
        assertTrue("follow-up speech matrix failures: ${failures.joinToString("; ")} :: ${outcomes.joinToString(" | ")}", failures.isEmpty())
    }

    // ---- native 5 s silence -------------------------------------------------------------------------------

    @Test
    fun nativeSilenceEndsAtFiveSecondsWithoutSpeech() {
        val finishedAt = AtomicLong(-1)
        var speech = true
        val capture = NativeAudioCapture(onFinished = { _, error, hasSpeech, _ ->
            finishedAt.set(FakeMic.nowMs())
            speech = hasSpeech
            FakeMic.mark("CLIP_OFFER speech=$hasSpeech error=${error.isNotEmpty()}")
        })
        val startMs = FakeMic.nowMs()
        capture.start("sil-1")
        val done = await(9_000) { capture.poll("sil-1")["done"] == true }
        val elapsed = finishedAt.get() - startMs
        dumpMicTrace("B-silence")
        println("NATIVE_TRACE B silence-end-ms=$elapsed")
        assertTrue("silence must end the capture", done)
        assertFalse("no speech must be offered", speech)
        assertTrue("native no-speech end must be ~5000 ms, was ${elapsed}ms", elapsed in 4_800L..6_000L)
    }

    // ---- start succeeds, first frame never arrives ----------------------------------------------------------

    @Test
    fun startWithoutFirstFrameIsRecordingButNotSpeechAndCancelReleases() {
        FakeMic.neverDeliverFrames = true
        val clips = CopyOnWriteArrayList<Boolean>()
        val capture = NativeAudioCapture(onFinished = { _, _, speech, _ -> clips.add(speech) })
        val started = capture.start("nf-1")
        assertEquals(true, started["ok"])
        Thread.sleep(2_000)
        val polled = capture.poll("nf-1")
        println("NATIVE_TRACE C poll listening=${polled["listening"]} done=${polled["done"]} speech=${polled["speech"]}")
        assertEquals(true, polled["listening"])
        assertEquals(false, polled["speech"])
        val cancelled = capture.cancel("nf-1")
        assertEquals(true, cancelled["done"])
        FakeMic.neverDeliverFrames = false
        assertEquals("recorder must be released so a fresh start works", true, capture.start("nf-2")["ok"])
        capture.cancel("nf-2")
        dumpMicTrace("C-no-first-frame")
        assertTrue("no first frame was delivered before stop", FakeMic.trace.indexOfFirst { it.endsWith("AR_STOP") } <
            FakeMic.trace.indexOfFirst { it.endsWith("AR_FIRST_FRAME") }.let { if (it < 0) Int.MAX_VALUE else it })
        assertFalse("no clip may be offered for a capture that never produced a frame", clips.contains(true))
    }

    // ---- startup failure, then a fresh start must succeed ----------------------------------------------------

    @Test
    fun busyStartupFailureReleasesOwnershipThenFreshStartSucceeds() {
        FakeMic.startFailures = 1
        val capture = NativeAudioCapture(onFinished = { _, _, _, _ -> })
        val first = runCatching { capture.start("sf-1") }.exceptionOrNull()
        val second = runCatching { capture.start("sf-2") }.exceptionOrNull()
        dumpMicTrace("D-busy-startup")
        println("NATIVE_TRACE D first=${first?.javaClass?.simpleName} second=${second?.javaClass?.simpleName}:${second?.message}")
        assertNotNull("startup must fail while AudioRecord is busy", first)
        assertNull("fresh start after a failed startup must not be blocked by the failed capture (second=${second?.message})", second)
        capture.cancel("sf-2")
    }

    @Test
    fun uninitializedStartupFailureReleasesOwnershipThenFreshStartSucceeds() {
        FakeMic.initFailures = 1
        val capture = NativeAudioCapture(onFinished = { _, _, _, _ -> })
        val first = runCatching { capture.start("si-1") }.exceptionOrNull()
        val second = runCatching { capture.start("si-2") }.exceptionOrNull()
        dumpMicTrace("D-init-startup")
        println("NATIVE_TRACE D2 first=${first?.javaClass?.simpleName}:${first?.message} second=${second?.message}")
        assertNotNull("startup must fail when AudioRecord is uninitialized", first)
        assertNull("fresh start after a failed init must not be blocked (second=${second?.message})", second)
        capture.cancel("si-2")
    }

    // ---- rearm: release lag, startup failure during rearm, then a fresh rearm -------------------------------

    @Test
    fun rearmWithReleaseLagThenStartupFailureThenFreshRearm() {
        val stage1 = FakeMic.trace.size
        WakeWordService.pauseForSpeech { }
        WakeWordService.resumeAfterSpeech()
        assertTrue("first rearm must execute", await(5_000) { rearmCount() == 1 })
        assertMicStartedAfterEngine("stage1-first-rearm", stage1)
        snap("E1-rearm-ok")

        val stage2 = FakeMic.trace.size
        FakeMic.releaseDelayMs = 300 // previous AudioRecord still draining when the next rearm starts
        WakeWordService.pauseForSpeech { }
        WakeWordService.resumeAfterSpeech()
        assertTrue("rearm after release lag must execute", await(5_000) { rearmCount() == 2 })
        assertMicStartedAfterEngine("stage2-release-lag-rearm", stage2)
        FakeMic.releaseDelayMs = 0
        snap("E2-release-lag-ok")

        // Production WakeWordManager.start() returns true once its coroutine is launched; a busy AudioRecord
        // is then a "microphone hiccup" retried by the recovery budget. Assert that real recovery path.
        FakeMic.startFailures = 1
        val busyBefore = FakeMic.trace.size
        FakeMic.mark("TL E3_INJECT startFailures=1 rearmBefore=${rearmCount()}")
        WakeWordService.pauseForSpeech { }
        WakeWordService.resumeAfterSpeech()
        FakeMic.mark("TL E3_RESUME_CALLED")
        val busyObserved = await(5_000) { FakeMic.trace.any { it.endsWith("AR_START_BUSY") } }
        snap("E3-after-busy-wait")
        dumpMicTrace("E3-diagnostic")
        assertTrue(
            "startup failure must be observed by the real manager (busyObserved=$busyObserved rearmExecuted=${rearmCount()} " +
                "rearmErrors=${rearmErrors()} e3Trace=${FakeMic.trace.drop(busyBefore).takeLast(14).joinToString("|")} " +
                "events=${events.takeLast(8).joinToString("|")})",
            busyObserved,
        )
        val recoveredAfterBusy = await(10_000) {
            val busyIdx = FakeMic.trace.indexOfLast { it.endsWith("AR_START_BUSY") }
            busyIdx >= busyBefore && FakeMic.trace.drop(busyIdx + 1).any { it.endsWith("AR_RECORDING") }
        }
        snap("E3-busy-then-retry")
        dumpMicTrace("E3-busy-retry")
        assertTrue("manager must retry and reach RECORDING after a busy startup", recoveredAfterBusy)
        assertMicStartedAfterEngine("stage3-busy-retry", busyBefore)
        assertTrue("startup failure must not leave the lease owned", await(2_000) { !MicrophoneOwnership.busy() || rearmCount() >= 3 })

        val fresh = FakeMic.trace.size
        WakeWordService.pauseForSpeech { }
        WakeWordService.resumeAfterSpeech()
        assertTrue("a fresh wake after the failure must rearm", await(5_000) { rearmCount() >= 4 })
        assertMicStartedAfterEngine("stage4-fresh-rearm", fresh)
        snap("E4-fresh-rearm-ok")
        dumpMicTrace("E-rearm-sequence")
        assertTrue("rearm count must advance after recovery", rearmCount() >= 4)
    }

    // ---- existing lease/guard ordering (kept) -------------------------------------------------------------

    @Test
    fun followUpLeaseTakenBeforeSpeechFlagIsClearedBlocksRearmUntilLeaseReleased() {
        WakeWordService.pauseForSpeech { } // TTS starts: speechActive=true, paused
        snap("1-tts-start")
        setCaptureLease(true) // follow-up lease taken while speechActive is still set
        WakeWordService.resumeAfterSpeech() // TTS end: speechActive=false, schedules rearm
        snap("2-lease-held-tts-end")
        Thread.sleep(800) // beyond the 300 ms rearm delay
        snap("3-after-guard-window")
        assertTrue("follow-up lease must stay owned", flag("captureActive"))
        assertTrue("rearm must not run while the follow-up lease is held", WakeWordService.isPausedForSpeech)
        assertTrue("guard must have skipped the rearm", events.any { it.startsWith("REARM_SKIPPED/") && it.endsWith("rearm_guard") })
        setCaptureLease(false) // follow-up silence released the lease
        val rearmed = await(5_000) { !WakeWordService.isPausedForSpeech }
        snap("4-lease-released")
        assertTrue("rearm must follow the lease release", rearmed)
    }

    @Test
    fun ttsEndInjectedAt0_100_500msAfterLeaseReleaseRearmsExactlyOnce() {
        for (delayMs in listOf(0L, 100L, 500L)) {
            FakeMic.mark("TL iter delay=${delayMs}ms begin")
            WakeWordService.pauseForSpeech { }
            FakeMic.mark("TL TTS_START-paused")
            setCaptureLease(true)
            FakeMic.mark("TL LEASE_ON")
            setCaptureLease(false) // follow-up released the lease while TTS still owns the flag
            FakeMic.mark("TL LEASE_OFF (TTS still owns flag)")
            Thread.sleep(delayMs)
            FakeMic.mark("TL TTS_END injected after ${delayMs}ms")
            WakeWordService.resumeAfterSpeech() // TTS end injected at delayMs after the release
            val rearmed = await(5_000) { !WakeWordService.isPausedForSpeech }
            FakeMic.mark("TL standby-returned=$rearmed")
            snap("tts-end-at-${delayMs}ms")
            assertTrue("rearm must follow TTS end at $delayMs ms", rearmed)
        }
        dumpMicTrace("E-ttsEnd-timeline")
        val executed = events.count { it.startsWith("REARM_EXECUTED/") }
        assertEquals(
            "exactly one rearm per injected TTS end; events=${events.joinToString("|")}",
            3, executed,
        )
    }

    // ---- production startCapture failure chain (PhonePlugin.startCapture / JS failure path) ------------------

    @Test
    fun startCaptureFailureMustNotLeaveWakeStandbyPaused() {
        // Mirrors PhonePlugin.startCapture: WakeWordService.pauseForSpeech { audioCapture.start(id) }, failure -> invoke.reject.
        // audioCapture's onFinished mirrors PhonePlugin.audioCapture: onFinished -> WakeWordService.resumeAfterSpeech().
        // JS failure path (useVoice.startListen catch): micRef.release/cancel, then setVoiceCaptureLease(false)
        // which reaches WakeWordService.setCaptureActive(false).
        FakeMic.startFailures = 1
        val capture = NativeAudioCapture(onFinished = { _, error, speech, _ ->
            FakeMic.mark("CAPTURE_FINISHED error=${error.isNotEmpty()} speech=$speech")
            WakeWordService.resumeAfterSpeech()
        })
        var callbackRan = false
        var startFailure: Throwable? = null
        WakeWordService.pauseForSpeech {
            callbackRan = true
            startFailure = runCatching { capture.start("sc-1") }.exceptionOrNull()
        }
        snap("F-after-reject")
        assertTrue("pause callback must run (start attempted)", callbackRan)
        assertNotNull("start must fail for this scenario", startFailure)
        capture.cancel("sc-1")
        WakeWordService.setCaptureActive(false)
        val standbyReturned = await(5_000) { !WakeWordService.isPausedForSpeech }
        snap("F-after-lease-off")
        dumpMicTrace("F-start-failure-standby")
        assertTrue("wake standby must return after a failed follow-up start", standbyReturned)
    }

    @Test
    fun manualStartStopStartFinishesOncePerCaptureAndRecords() {
        val finishes = CopyOnWriteArrayList<String>()
        val capture = NativeAudioCapture(onFinished = { id, _, _, _ -> finishes.add(id) })
        assertEquals(true, capture.start("m-1")["ok"])
        Thread.sleep(300)
        capture.stop("m-1")
        assertEquals(true, capture.start("m-2")["ok"])
        Thread.sleep(300)
        capture.stop("m-2")
        dumpMicTrace("G-manual-start-stop-start")
        assertEquals(listOf("m-1", "m-2"), finishes.toList())
    }
}
