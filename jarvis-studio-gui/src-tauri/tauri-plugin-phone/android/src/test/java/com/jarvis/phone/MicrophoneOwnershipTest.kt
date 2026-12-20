package com.jarvis.phone

import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MicrophoneOwnershipTest {
    @Before fun resetOwnership() { MicrophoneOwnership.resetForTesting() }

    @Test fun resetPathsClearNativeLockoutAndWakeClaim() {
        val resetters = listOf<() -> Unit>(
            { MicrophoneOwnership.reset() },
            { MicrophoneOwnership.resetForTesting() },
            { MicrophoneOwnership.releaseAll() },
        )
        resetters.forEach { resetter ->
            MicrophoneOwnership.acquireNative()!!
            assertTrue(MicrophoneOwnership.isNativeSttActive())
            resetter()
            assertFalse(MicrophoneOwnership.isNativeSttActive())
            assertTrue(MicrophoneOwnership.canAcquireForWakeWord())
            val wake = MicrophoneOwnership.acquireWake()!!
            MicrophoneOwnership.release(wake)
        }
    }

    @Test fun wakeMustReleaseBeforeNativeCanAcquire() {
        MicrophoneOwnership.endConversation()
        val wake = MicrophoneOwnership.acquireWake()!!
        try {
            MicrophoneOwnership.beginConversation()
            assertNull(MicrophoneOwnership.acquireNative())
            MicrophoneOwnership.release(wake)
            val native = MicrophoneOwnership.acquireNative()!!
            try { assertNull(MicrophoneOwnership.acquireWake()) }
            finally { MicrophoneOwnership.finishNativeStt(native) }
        } finally { MicrophoneOwnership.release(wake); MicrophoneOwnership.endConversation() }
    }
    @Test fun nativeCompletionDoesNotRearmDuringModelOrDilara() {
        MicrophoneOwnership.beginConversation()
        val native = MicrophoneOwnership.acquireNative()!!
        assertTrue(MicrophoneOwnership.isNativeSttActive())
        assertFalse(MicrophoneOwnership.canAcquireForWakeWord())
        MicrophoneOwnership.finishNativeStt(native)
        assertFalse(MicrophoneOwnership.isNativeSttActive())
        try { repeat(1000) { assertNull(MicrophoneOwnership.acquireWake()) } }
        finally { MicrophoneOwnership.endConversation() }
        val wake = MicrophoneOwnership.acquireWake()!!
        MicrophoneOwnership.release(wake)
    }
    @Test fun completedSttKeepsConversationMicReservationUntilExplicitClose() {
        MicrophoneOwnership.beginConversation()
        val native = MicrophoneOwnership.acquireNative()!!
        assertTrue(MicrophoneOwnership.retainNativeForConversation(native))
        assertFalse(MicrophoneOwnership.isNativeSttActive())
        assertTrue(MicrophoneOwnership.busy())
        assertFalse(MicrophoneOwnership.canAcquireForWakeWord())
        assertNull(MicrophoneOwnership.acquireNative())
        assertTrue(MicrophoneOwnership.resumeNativeStt(native))
        assertTrue(MicrophoneOwnership.isNativeSttActive())
        assertTrue(MicrophoneOwnership.retainNativeForConversation(native))

        MicrophoneOwnership.endConversation()
        MicrophoneOwnership.releaseConversationStt(native)
        assertTrue(MicrophoneOwnership.canAcquireForWakeWord())
        val wake = MicrophoneOwnership.acquireWake()!!
        MicrophoneOwnership.release(wake)
    }
    @Test fun staleCallbackCannotUnlockNewOwner() {
        val old = MicrophoneOwnership.acquireNative()!!
        MicrophoneOwnership.finishNativeStt(old)
        val current = MicrophoneOwnership.acquireNative()!!
        try {
            MicrophoneOwnership.finishNativeStt(old)
            assertTrue(MicrophoneOwnership.busy())
            assertNull(MicrophoneOwnership.acquireNative())
        } finally { MicrophoneOwnership.finishNativeStt(current) }
    }
    @Test fun closingConversationDoesNotStealActiveNativeMic() {
        MicrophoneOwnership.beginConversation()
        val native = MicrophoneOwnership.acquireNative()!!
        MicrophoneOwnership.endConversation()
        try { assertNull(MicrophoneOwnership.acquireWake()) }
        finally { MicrophoneOwnership.finishNativeStt(native) }
    }
    @Test fun watchdogRecoveryClearsConversationAndStaleNativeLeaseOnly() {
        MicrophoneOwnership.beginConversation()
        val native = MicrophoneOwnership.acquireNative()!!
        MicrophoneOwnership.recoverConversation()
        assertFalse(MicrophoneOwnership.dormant())
        assertFalse(MicrophoneOwnership.busy())
        assertFalse(MicrophoneOwnership.isNativeSttActive())
        assertTrue(MicrophoneOwnership.canAcquireForWakeWord())
        // A later stale finish must not affect a new wake-word owner.
        val wake = MicrophoneOwnership.acquireWake()!!
        MicrophoneOwnership.finishNativeStt(native)
        assertTrue(MicrophoneOwnership.busy())
        MicrophoneOwnership.release(wake)
    }
    @Test fun simultaneousClaimersNeverOverlapOrDeadlock() {
        val executor = Executors.newFixedThreadPool(8)
        val latch = CountDownLatch(8)
        val owners = AtomicInteger(0)
        val max = AtomicInteger(0)
        try {
            repeat(8) {
                executor.execute {
                    try {
                        repeat(500) {
                            val token = MicrophoneOwnership.acquireNative()
                            if (token != null) {
                                val count = owners.incrementAndGet()
                                max.updateAndGet { previous -> maxOf(previous, count) }
                                Thread.yield()
                                owners.decrementAndGet()
                                MicrophoneOwnership.finishNativeStt(token)
                            }
                        }
                    } finally { latch.countDown() }
                }
            }
            assertTrue("Claims must settle without blocking the UI or deadlock", latch.await(5, TimeUnit.SECONDS))
            assertEquals(1, max.get())
            assertFalse(MicrophoneOwnership.busy())
        } finally { executor.shutdownNow() }
    }
}
