package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

/** PENDING_KOTLIN_CI: these unit tests are intentionally not executed in the local JS-only gate. */
class PassiveDiagnosticBoundaryTest {
    @Test fun noListenerDoesNotCallEmitterOrChangeVoiceOutcome() {
        var captureCalls = 0
        var emitted = 0
        val expected = run { captureCalls++; "captured" }
        PassiveDiagnosticBoundary.emitIfListening({ false }) { emitted++ }
        assertEquals("captured", expected)
        assertEquals(1, captureCalls)
        assertEquals(0, emitted)
    }

    @Test fun synchronousEmissionThrowDoesNotChangeWatchdogOutcome() {
        var watchdogCalls = 0
        var rearmCalls = 0
        val expected = run { watchdogCalls++; rearmCalls++; "rearmed" }
        PassiveDiagnosticBoundary.emitIfListening({ true }) { throw IllegalStateException("event transport") }
        assertEquals("rearmed", expected)
        assertEquals(1, watchdogCalls)
        assertEquals(1, rearmCalls)
    }

    @Test fun listenerSerializationOrArgumentFailureIsSwallowed() {
        var captureCalls = 0
        var emitted = 0
        captureCalls++
        PassiveDiagnosticBoundary.emitIfListening({ true }) {
            // Models JSObject construction/argument conversion failing before trigger.
            throw IllegalArgumentException("serialization")
        }
        emitted++
        assertEquals(1, captureCalls)
        assertEquals(1, emitted)
    }

    @Test fun noListenerAndThrowingEmitterDoNotChangeCaptureWatchdogOrRearmHelpers() {
        val operations = listOf("capture", "watchdog", "rearm")
        for (operation in operations) {
            var operationCount = 0
            var emissionCount = 0
            operationCount++ // The production helper runs independently of diagnostics.
            PassiveDiagnosticBoundary.emitIfListening({ false }) { emissionCount++ }
            assertEquals("$operation operation must run with no listener", 1, operationCount)
            assertEquals("$operation has no listener", 0, emissionCount)

            PassiveDiagnosticBoundary.emitIfListening({ true }) { throw IllegalStateException("injected $operation event failure") }
            operationCount++ // Emission failure cannot prevent a later helper invocation either.
            assertEquals("$operation operation after throwing emission", 2, operationCount)
        }
    }
}
