package com.jarvis.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Test-only validation of the REAL WakeWordService (Robolectric service lifecycle) and the REAL
 * NativeAudioCapture. Only the Android framework boundary (AudioRecord, power, notifications) is
 * supplied by Robolectric; no production state is set directly. Ordering is driven through the
 * production companion API (pauseForSpeech / resumeAfterSpeech) and the production private
 * lease/rearm functions (setCaptureLease, scheduleSpeechRearm) via reflection.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeFollowUpLifecycleTest {
    private val events = CopyOnWriteArrayList<String>()
    private lateinit var controller: ServiceController<WakeWordService>
    private lateinit var service: WakeWordService

    @Before
    fun setUp() {
        // Environment condition only (granted at install on a real device): the production
        // start path refuses to open AudioRecord without RECORD_AUDIO.
        org.robolectric.shadows.ShadowApplication.getInstance().grantPermissions("android.permission.RECORD_AUDIO")
        WakeWordService.diagnosticEventSink = { stage, _, status, reason, _, _, _, _ ->
            events.add("$stage/$status/$reason")
        }
        controller = Robolectric.buildService(WakeWordService::class.java)
        service = controller.create().get()
    }

    @After
    fun tearDown() {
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

    private fun snap(label: String) {
        println(
            "NATIVE_TRACE $label pausedForSpeech=${WakeWordService.isPausedForSpeech} " +
                "speechActive=${flag("speechActive")} captureActive=${flag("captureActive")} " +
                "dormant=${MicrophoneOwnership.dormant()} busy=${MicrophoneOwnership.busy()}",
        )
    }

    private fun await(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(25)
        }
        return condition()
    }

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
    fun leaseReleasedWhileSpeechFlagStillSetIsSkippedThenRearmsWhenTtsResumes() {
        WakeWordService.pauseForSpeech { }
        setCaptureLease(true)
        setCaptureLease(false) // schedules a rearm while speechActive is still true
        snap("1-lease-released-during-tts")
        Thread.sleep(800)
        snap("2-after-guard-window")
        assertTrue("speechActive must block the rearm", WakeWordService.isPausedForSpeech)
        assertTrue("guard must have skipped on speechActive", events.any { it.endsWith("rearm_guard") })
        WakeWordService.resumeAfterSpeech()
        val rearmed = await(5_000) { !WakeWordService.isPausedForSpeech }
        snap("3-tts-end")
        assertTrue("rearm must follow TTS completion once speechActive clears", rearmed)
    }
    @Test
    fun ttsEndInjectedAt0_100_500msAfterLeaseReleaseRearmsExactlyOnce() {
        for (delayMs in listOf(0L, 100L, 500L)) {
            WakeWordService.pauseForSpeech { }
            setCaptureLease(true)
            setCaptureLease(false) // follow-up released the lease while TTS still owns the flag
            Thread.sleep(delayMs)
            WakeWordService.resumeAfterSpeech() // TTS end injected at delayMs after the release
            val rearmed = await(5_000) { !WakeWordService.isPausedForSpeech }
            snap("tts-end-at-${delayMs}ms")
            assertTrue("rearm must follow TTS end at ${delayMs} ms", rearmed)
        }
        val executed = events.count { it.startsWith("REARM_EXECUTED/") }
        println("NATIVE_TRACE events=${events.joinToString("|")}")
        org.robolectric.shadows.ShadowLog.getLogs()
            .filter { it.msg.contains("REARM") || it.msg.contains("exception") || it.msg.contains("Exception") }
            .forEach { println("NATIVE_TRACE log[${it.tag}] ${it.msg.take(400)}") }
        assertEquals("exactly one rearm per injected TTS end; events=${events.joinToString("|")}", 3, executed)
    }

    @Test
    fun nativeStartIsReadyWithoutFirstFrameAndCancelsCleanly() {
        val finished = CopyOnWriteArrayList<String>()
        val capture = NativeAudioCapture(onFinished = { id, failure, speech, _ -> finished.add("$id/$failure/$speech") })
        val started = capture.start("ready-1")
        println("NATIVE_TRACE start ok=${started["ok"]} listening=${started["listening"]}")
        val polled = capture.poll("ready-1")
        println("NATIVE_TRACE poll-after-start listening=${polled["listening"]} done=${polled["done"]} speech=${polled["speech"]}")
        assertEquals(true, started["ok"])
        assertEquals(true, polled["listening"])
        capture.cancel("ready-1")
        println("NATIVE_TRACE cancel done=${capture.poll("ready-1")["done"]}")
    }

    @Test
    fun startupFailureWhileCaptureOwnedThenReleaseAllowsStart() {
        val capture = NativeAudioCapture(onFinished = { _, _, _, _ -> })
        capture.start("own-1")
        val failure = runCatching { capture.start("own-2") }.exceptionOrNull()
        println("NATIVE_TRACE second-start-failure=${failure?.javaClass?.simpleName}:${failure?.message}")
        assertNotNull("a second start on an active capture must fail", failure)
        capture.cancel("own-1")
        val restarted = capture.start("own-3")
        println("NATIVE_TRACE restart-after-release ok=${restarted["ok"]}")
        assertEquals(true, restarted["ok"])
        capture.cancel("own-3")
    }
}
