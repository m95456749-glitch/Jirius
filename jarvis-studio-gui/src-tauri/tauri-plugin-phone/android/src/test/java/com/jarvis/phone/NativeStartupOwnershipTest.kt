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
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplication
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Test-only checks of the REAL NativeAudioCapture with only the AudioRecord hardware boundary faked
 * (FakeAudioRecordShadow / FakeMic). No production state is written and no internal method is called.
 * The trace records state and ordering only: no PCM, transcript or payload.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [FakeAudioRecordShadow::class])
class NativeStartupOwnershipTest {
    private data class Finish(val id: String, val error: String, val speech: Boolean)

    private val finishes = CopyOnWriteArrayList<Finish>()
    private val sink: (String, String, Boolean, ByteArray?) -> Unit = { id, error, speech, _ ->
        finishes.add(Finish(id, error, speech))
    }

    @Before
    fun setUp() {
        FakeMic.reset()
        ShadowApplication.getInstance().grantPermissions("android.permission.RECORD_AUDIO")
    }

    @After
    fun tearDown() {
        FakeMic.reset()
    }

    private fun countFor(id: String) = finishes.count { it.id == id }

    private fun awaitTrue(timeoutMs: Long, cond: () -> Boolean): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            if (cond()) return true
            Thread.sleep(10)
        }
        return cond()
    }

    @Test
    fun busyStartupReportsFailureOnceAndReleasesAudioRecord() {
        FakeMic.startFailures = 1
        val capture = NativeAudioCapture(onFinished = sink)
        val first = runCatching { capture.start("own-busy-1") }.exceptionOrNull()
        assertNotNull("startup must fail while AudioRecord is busy", first)
        assertEquals("startup failure must be reported exactly once", 1, countFor("own-busy-1"))
        assertTrue("failed AudioRecord must be released", FakeMic.trace.any { it.endsWith("AR_RELEASE_END") })
        assertNotNull("failed AudioRecord must be released in the failure path",
            FakeMic.trace.firstOrNull { it.endsWith("AR_RELEASE_BEGIN") })
    }

    @Test
    fun uninitializedStartupReportsFailureOnceAndReleasesAudioRecord() {
        FakeMic.initFailures = 1
        val capture = NativeAudioCapture(onFinished = sink)
        val first = runCatching { capture.start("own-init-1") }.exceptionOrNull()
        assertNotNull("startup must fail when AudioRecord is uninitialized", first)
        assertEquals("startup failure must be reported exactly once", 1, countFor("own-init-1"))
        assertTrue("uninitialized AudioRecord must be released", FakeMic.trace.any { it.endsWith("AR_RELEASE_END") })
    }

    @Test
    fun freshStartAfterBusyFailureSucceedsWithoutManualCancel() {
        FakeMic.startFailures = 1
        val capture = NativeAudioCapture(onFinished = sink)
        runCatching { capture.start("own-fresh-1") }
        val second = runCatching { capture.start("own-fresh-2") }.exceptionOrNull()
        assertNull("fresh start must not be blocked by the failed capture (${second?.message})", second)
        assertEquals("the failed capture must not be reported again by the fresh start", 1, countFor("own-fresh-1"))
        assertEquals("the fresh capture must not be reported as finished", 0, countFor("own-fresh-2"))
        capture.cancel("own-fresh-2")
    }

    @Test
    fun secondStartWhileActiveDoesNotFinishOrReleaseActiveCapture() {
        val capture = NativeAudioCapture(onFinished = sink)
        capture.start("own-active-1")
        val second = runCatching { capture.start("own-active-2") }.exceptionOrNull()
        assertNotNull("a second start while capture is active must be refused", second)
        assertEquals("refused start must not report a finish for the active capture", 0, countFor("own-active-1"))
        assertEquals("refused start must not report a finish for itself", 0, countFor("own-active-2"))
        val poll = capture.poll("own-active-1")
        assertEquals("active capture must still own the session", true, poll["ok"])
        assertFalse("active capture must not be marked done by a refused start", poll["done"] as Boolean)
        capture.cancel("own-active-1")
    }

    @Test
    fun staleCallbackFromCancelledCaptureDoesNotCorruptNewCapture() {
        val capture = NativeAudioCapture(onFinished = sink)
        capture.start("own-stale-1")
        capture.cancel("own-stale-1")
        capture.start("own-stale-2")
        awaitTrue(2_000) { countFor("own-stale-1") >= 1 }
        val newPoll = capture.poll("own-stale-2")
        assertEquals("new capture must still own the session", true, newPoll["ok"])
        assertFalse("stale callback must not mark the new capture done", newPoll["done"] as Boolean)
        assertEquals("new capture must not be finished by the stale callback", 0, countFor("own-stale-2"))
        assertTrue("cancelled capture must report at most once", countFor("own-stale-1") <= 1)
        capture.cancel("own-stale-2")
    }

    @Test
    fun manualStartStopStartStillFinishesOncePerCapture() {
        val capture = NativeAudioCapture(onFinished = sink)
        capture.start("own-man-1")
        capture.stop("own-man-1")
        capture.start("own-man-2")
        capture.stop("own-man-2")
        assertEquals("first manual capture must finish exactly once", 1, countFor("own-man-1"))
        assertEquals("second manual capture must finish exactly once", 1, countFor("own-man-2"))
    }
}
