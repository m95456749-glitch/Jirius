package com.jarvis.phone

/** Outcome of one lease request. `reason` is a fixed label shared with the JS diagnostics allow-list. */
internal enum class LeaseOutcome(val reason: String) {
    OK("none"),
    DUPLICATE("lease_active"),
    NOT_HELD("lease_not_held"),
}

/**
 * Counts outstanding conversation-capture lease requests from JavaScript (NEX-M7-05 step 1).
 * It is diagnostic state only: it never decides whether the microphone is released.
 * A duplicate acquire is counted (count 2) so that a missing release stays visible in the data.
 * A release with nothing outstanding keeps the count at 0 and reports NOT_HELD.
 */
internal class CaptureLeaseCounter {
    private var outstanding = 0

    @Synchronized fun count(): Int = outstanding

    /** Returns the count after the request and the outcome. */
    @Synchronized fun acquire(): Pair<Int, LeaseOutcome> {
        val outcome = if (outstanding > 0) LeaseOutcome.DUPLICATE else LeaseOutcome.OK
        outstanding++
        return outstanding to outcome
    }

    @Synchronized fun release(): Pair<Int, LeaseOutcome> {
        if (outstanding == 0) return 0 to LeaseOutcome.NOT_HELD
        outstanding--
        return outstanding to LeaseOutcome.OK
    }
}
