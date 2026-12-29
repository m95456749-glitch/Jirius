package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/** Pure deterministic tests over the production turn gate/store; no Android audio/runtime. */
class WakeTurnContractTest {
    private fun companionField(name: String) = runCatching {
        WakeWordService::class.java.getDeclaredField(name)
    }.getOrElse {
        WakeWordService::class.java.getField("Companion").get(null).javaClass.getDeclaredField(name)
    }.apply { isAccessible = true }

    private fun serviceField(name: String) =
        WakeWordService::class.java.getDeclaredField(name).apply { isAccessible = true }

    private fun activeServiceFor(seq: Int) {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val service = unsafeClass.getMethod("allocateInstance", Class::class.java)
            .invoke(unsafeField.get(null), WakeWordService::class.java) as WakeWordService
        serviceField("activeWakeTurnSeq").setInt(service, seq)
        serviceField("wakeTurnState").set(service, WakeTurnState().apply { begin(seq) })
        val companion = WakeWordService::class.java.getField("Companion").get(null)
        companionField("instance").set(companion, service)
    }

    private fun clearService() {
        val companion = WakeWordService::class.java.getField("Companion").get(null)
        companionField("instance").set(companion, null)
        companionField("lastPreRoll").set(companion, null)
    }

    @Test
    fun noActionPollControlArgsKeepOrdinaryPollingMode() {
        val args = WakeTurnControlArgs()
        assertEquals("", args.action)
        assertEquals(0, args.seq)
        assertEquals("unknown", args.outcome)
        assertFalse(args.deferRearm)
    }

    @Test
    fun lostPollResponseCanRetrySameSequenceWithoutLosingClip() {
        val seq = 930_041
        activeServiceFor(seq)
        val companion = WakeWordService::class.java.getField("Companion").get(null)
        val clip = WakeWordService.Companion.PreRoll(seq, "UklGRg==", true)
        companionField("lastPreRoll").set(companion, clip)
        try {
            val lostResponse = WakeWordService.takePreRoll(seq)
            assertNotNull(lostResponse)
            val retry = WakeWordService.takePreRoll(seq)
            assertNotNull("poll must not consume an unacknowledged clip", retry)
            assertEquals(lostResponse?.wavBase64, retry?.wavBase64)
            assertEquals(seq, retry?.seq)
        } finally { clearService() }
    }

    @Test
    fun receiptAndTerminalAcksAreIdempotentAndStaleSeqCannotAffectNewTurn() {
        val state = WakeTurnState()
        state.begin(930_042)
        assertFalse(state.acknowledgeReceipt(930_041, clipAvailable = true))
        assertTrue(state.acknowledgeReceipt(930_042, clipAvailable = true))
        assertTrue(state.acknowledgeReceipt(930_042, clipAvailable = true))
        assertTrue(state.complete(930_042, deferRearm = false))
        assertFalse(state.complete(930_042, deferRearm = false))
        assertTrue(state.claimRearm(930_042))
        assertFalse(state.claimRearm(930_042))

        state.begin(930_043)
        assertFalse(state.acknowledgeReceipt(930_042, clipAvailable = true))
        assertFalse(state.complete(930_042, deferRearm = false))
        assertTrue(state.isActive(930_043))
    }

    @Test
    fun activeConversationLeaseDefersRearmUntilTheLeaseOwnerReleasesIt() {
        val state = WakeTurnState().apply { begin(930_045) }
        assertTrue(state.complete(930_045, deferRearm = true))
        assertFalse(state.claimRearm(930_045))
        assertTrue(state.releaseDeferredLease(930_045))
        assertFalse(state.releaseDeferredLease(930_045))
        assertFalse(state.claimRearm(930_045))
    }

    @Test
    fun clearingTurnOnStopOrDestructionInvalidatesLateAcksWithoutRearm() {
        val state = WakeTurnState().apply { begin(930_046) }
        state.clear()
        assertFalse(state.acknowledgeReceipt(930_046, clipAvailable = true))
        assertFalse(state.complete(930_046, deferRearm = false))
        assertFalse(state.claimRearm(930_046))
    }

    @Test
    fun watchdogAndJsCompletionRaceHasExactlyOneTerminalWinner() {
        val state = WakeTurnState().apply { begin(930_044) }
        val gate = CountDownLatch(1)
        val winners = AtomicInteger(0)
        val callbacks = listOf(
            Thread { gate.await(); if (state.complete(930_044, deferRearm = false)) winners.incrementAndGet() },
            Thread { gate.await(); if (state.complete(930_044, deferRearm = false)) winners.incrementAndGet() },
        )
        callbacks.forEach(Thread::start)
        gate.countDown()
        callbacks.forEach(Thread::join)
        assertEquals(1, winners.get())
        assertNull(WakeWordService.takePreRoll(930_044)) // no service/active owner in this test
    }
}
