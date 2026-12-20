package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeRecoveryBudgetTest {
    @Test fun failureRetriesAreBoundedAndBackOff() {
        val budget = WakeRecoveryBudget()
        assertEquals(500L, budget.failureDelayMs())
        assertEquals(1000L, budget.failureDelayMs())
        assertEquals(2000L, budget.failureDelayMs())
        repeat(100) { assertEquals(null, budget.failureDelayMs()) }
    }

    @Test fun anImmediateReopenDoesNotAllowAnEndlessErrorLoop() {
        val budget = WakeRecoveryBudget()
        repeat(3) { i ->
            budget.progress(i * 100L)
            assertTrue(budget.failureDelayMs() != null)
        }
        budget.progress(500L)
        assertEquals(null, budget.failureDelayMs())
    }

    @Test fun thirtySecondsOfHealthyPcmRestoresTheRetryBudget() {
        val budget = WakeRecoveryBudget()
        repeat(3) { budget.failureDelayMs() }
        budget.progress(10_000L)
        budget.progress(39_999L)
        assertEquals(null, budget.failureDelayMs())
        budget.progress(50_000L)
        budget.progress(80_000L)
        assertEquals(500L, budget.failureDelayMs())
    }

    @Test fun repeatedEmptyReadsStopInsteadOfBusySpinning() {
        val progress = WakeReadProgress()
        assertTrue(progress.accept(0))
        assertTrue(progress.accept(0))
        assertFalse(progress.accept(0))
    }

    @Test fun realPcmResetsTheConsecutiveEmptyReadCounter() {
        val progress = WakeReadProgress()
        repeat(100) {
            assertTrue(progress.accept(0))
            assertTrue(progress.accept(1280))
        }
        assertFalse(progress.accept(-6))
    }

    @Test fun rearmStartupDetectsPositiveLengthAllZeroPcmAfter750ms() {
        val guard = StartupAudioSignalGuard()
        val silent = ShortArray(1280)
        assertFalse(guard.shouldRecreate(500L, silent, silent.size))
        assertTrue(guard.shouldRecreate(750L, silent, silent.size))
    }

    @Test fun anyNonZeroStartupPcmProvesTheInputPathIsAlive() {
        val guard = StartupAudioSignalGuard()
        val speech = ShortArray(1280).also { it[17] = 1 }
        assertFalse(guard.shouldRecreate(800L, speech, speech.size))
        assertFalse(guard.shouldRecreate(2_000L, ShortArray(1280), 1280))
    }
}
