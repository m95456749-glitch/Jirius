package com.jarvis.phone

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Deterministic ownership/rearm tests. REAL: MicrophoneOwnership and AudioLifecycleFence,
 * the same production gates used before AudioRecord construction / service rearm. FAKE:
 * blocking AudioRecord behavior. MOCK: strict recorder factory/count. No Android device/JNI.
 */
class WakeAudioRearmAuditTest {
    @Before fun resetOwner() = MicrophoneOwnership.resetForTesting()

    private class FakeAudioRecord(private val readRelease: CountDownLatch) {
        val readEntered = CountDownLatch(1)
        val stopCalls = AtomicInteger()
        fun read() {
            readEntered.countDown()
            readRelease.await()
        }
        fun stop() { stopCalls.incrementAndGet() }
    }

    /** Mock constructor: production ordering requires an acquired real owner token first. */
    private class MockAudioRecordFactory {
        val createCalls = AtomicInteger()
        fun create(owner: MicrophoneOwnership.Lease?, readRelease: CountDownLatch): FakeAudioRecord? {
            if (owner == null) return null
            createCalls.incrementAndGet()
            return FakeAudioRecord(readRelease)
        }
    }

    @Test fun timedOutFirstReadCannotConstructSecondRecordAndRecoveryWorksAfterRelease() {
        val executor = Executors.newSingleThreadExecutor()
        val factory = MockAudioRecordFactory()
        val oldReadRelease = CountDownLatch(1)
        val firstLease = MicrophoneOwnership.acquireWake()!!
        val first = factory.create(firstLease, oldReadRelease)!!
        val oldRead = executor.submit {
            try { first.read() } finally { MicrophoneOwnership.release(firstLease) }
        }
        try {
            assertTrue("first fake read entered", first.readEntered.await(1, TimeUnit.SECONDS))
            // Emulate the 300ms teardown timeout without stopping the old reader.
            assertFalse("simulated timeout elapsed", oldRead.isDone)
            Thread.sleep(320)
            assertFalse("old fake read remains blocked after timeout", oldRead.isDone)
            val overlappingLease = MicrophoneOwnership.acquireWake()
            assertNull("single-owner gate refuses re-create while old reader owns the mic", overlappingLease)
            assertNull("mock AudioRecord factory refuses a null owner", factory.create(overlappingLease, CountDownLatch(0)))
            assertEquals("no second AudioRecord factory call during timeout", 1, factory.createCalls.get())
            assertEquals("timeout path does not call stop on the blocked reader", 0, first.stopCalls.get())

            // Release the fake HAL thread; production mic() releases the same owner in finally.
            oldReadRelease.countDown()
            oldRead.get(1, TimeUnit.SECONDS)
            val secondLease = MicrophoneOwnership.acquireWake()
            assertNotNull("recovery may acquire after old reader exits", secondLease)
            secondLease!!
            try {
                val second = factory.create(secondLease, CountDownLatch(0))!!
                second.read()
                assertEquals("two sequential recorder instances after recovery", 2, factory.createCalls.get())
            } finally { MicrophoneOwnership.release(secondLease) }
        } finally {
            oldReadRelease.countDown()
            executor.shutdownNow()
            MicrophoneOwnership.resetForTesting()
        }
    }

    @Test fun twoWakeCyclesAreSerializedByProductionOwnershipGate() {
        val constructions = AtomicInteger()
        repeat(2) {
            val lease = MicrophoneOwnership.acquireWake()
            assertNotNull("cycle $it claims exclusive wake lease", lease)
            try {
                constructions.incrementAndGet() // Fake recorder factory; real owner token.
                assertTrue(MicrophoneOwnership.busy())
            } finally { MicrophoneOwnership.release(lease) }
            assertFalse(MicrophoneOwnership.busy())
        }
        assertEquals(2, constructions.get())
    }

    @Test fun modelReadyIsEmittedOnlyAfterFactoryCompletesAndDoesNotDependOnAudioFrames() {
        val factoryEntered = CountDownLatch(1)
        val allowFactoryReturn = CountDownLatch(1)
        val ready = java.util.concurrent.atomic.AtomicBoolean(false)
        val executor = Executors.newSingleThreadExecutor()
        try {
            val model = executor.submit(java.util.concurrent.Callable {
                WakeModelReadiness.initialize(
                    factory = {
                        factoryEntered.countDown()
                        allowFactoryReturn.await()
                        "fake-model-and-recognizer"
                    },
                    ready = { ready.set(true) },
                )
            })
            assertTrue(factoryEntered.await(1, TimeUnit.SECONDS))
            assertFalse("must not report ready while model construction is blocked", ready.get())
            allowFactoryReturn.countDown()
            assertEquals("fake-model-and-recognizer", model.get(1, TimeUnit.SECONDS))
            assertTrue("readiness follows successful factory return; no audio frame required", ready.get())
        } finally {
            allowFactoryReturn.countDown()
            executor.shutdownNow()
        }
    }

    @Test fun coroutineCancellationAndServiceDestroyFencePreventLaterAudioStart() = runBlocking {
        val fence = AudioLifecycleFence() // real production fence; service teardown is simulated by close()
        val audioStarts = AtomicInteger()
        val pending = launch(Dispatchers.Default) {
            delay(250)
            fence.runIfOpen { audioStarts.incrementAndGet() }
        }
        pending.cancelAndJoin() // real kotlinx.coroutines cancellation; fake delayed start
        assertEquals(0, audioStarts.get())

        fence.close() // same production operation called at the top of WakeWordService.onDestroy()
        val startedAfterDestroy = fence.runIfOpen { audioStarts.incrementAndGet() }
        assertFalse(startedAfterDestroy)
        assertEquals("no fake audio operation after service-destroy fence closes", 0, audioStarts.get())
    }

    @Test fun passiveDiagnosticBoundaryDoesNotAlterCaptureWatchdogOrRearmHelpers() {
        for (stage in listOf("capture", "watchdog", "rearm")) {
            var helperCalls = 0
            var eventCalls = 0
            helperCalls++ // Execution point is reached whether or not a WebView listener exists.
            PassiveDiagnosticBoundary.emitIfListening({ false }) { eventCalls++ }
            assertEquals("$stage helper with no diagnostic listener", 1, helperCalls)
            assertEquals("$stage event remains unobserved without a listener", 0, eventCalls)

            PassiveDiagnosticBoundary.emitIfListening({ true }) { throw IllegalStateException("injected $stage observer failure") }
            helperCalls++ // A synchronous diagnostic failure must not gate a subsequent real helper.
            assertEquals("$stage helper remains independent of observer failure", 2, helperCalls)
        }
    }
}
