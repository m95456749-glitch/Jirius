package com.jarvis.phone

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MicrophoneOwnershipTest {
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
        MicrophoneOwnership.finishNativeStt(native)
        try { repeat(1000) { assertNull(MicrophoneOwnership.acquireWake()) } }
        finally { MicrophoneOwnership.endConversation() }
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
