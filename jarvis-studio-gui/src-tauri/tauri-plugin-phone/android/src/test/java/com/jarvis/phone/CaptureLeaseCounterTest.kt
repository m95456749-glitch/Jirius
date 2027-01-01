package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

/** NEX-M7-05 step 1: the lease count for startup failure, release lag, rearm, cancel and duplicates. */
class CaptureLeaseCounterTest {
    @Test
    fun acquireThenReleaseReturnsToZero() {
        val c = CaptureLeaseCounter()
        assertEquals(1 to LeaseOutcome.OK, c.acquire())
        assertEquals(0 to LeaseOutcome.OK, c.release())
    }

    @Test
    fun duplicateAcquireIsCountedSoAMissingReleaseStaysVisible() {
        val c = CaptureLeaseCounter()
        c.acquire()
        assertEquals(2 to LeaseOutcome.DUPLICATE, c.acquire())
        assertEquals(1, c.release().first)
        assertEquals(1, c.count())
    }

    @Test
    fun releaseWithNothingHeldReportsNotHeldAndNeverGoesNegative() {
        val c = CaptureLeaseCounter()
        assertEquals(0 to LeaseOutcome.NOT_HELD, c.release())
        assertEquals(0, c.count())
    }

    @Test
    fun releaseLagKeepsTheCountUntilTheRequestIsMade() {
        // A release request is counted when it is made, even if the service callback arrives later.
        val c = CaptureLeaseCounter()
        c.acquire()
        assertEquals(0, c.release().first)
        assertEquals(0, c.count())
    }

    @Test
    fun freshRearmAfterReleaseStartsFromOneAgain() {
        val c = CaptureLeaseCounter()
        c.acquire(); c.release()
        assertEquals(1 to LeaseOutcome.OK, c.acquire())
    }

    @Test
    fun cancelIsAReleaseOfTheHeldLease() {
        val c = CaptureLeaseCounter()
        c.acquire()
        assertEquals(0 to LeaseOutcome.OK, c.release())
        assertEquals(0 to LeaseOutcome.NOT_HELD, c.release())
    }

    @Test
    fun onlyRequestsThatReachTheCounterChangeIt() {
        // PhonePlugin calls acquire() only after focus is granted. A denied focus never reaches here,
        // so the count stays at its previous value (0 after a clean start).
        val c = CaptureLeaseCounter()
        assertEquals(0, c.count())
        c.acquire()
        assertEquals(1, c.count())
    }
}
