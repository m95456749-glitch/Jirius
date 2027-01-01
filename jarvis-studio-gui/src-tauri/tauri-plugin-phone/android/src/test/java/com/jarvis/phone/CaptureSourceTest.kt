package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * NEX-M7-05 step 1: the capture source crosses the boundary as a fixed label.
 * Unknown or missing values become "unknown"; they are never guessed from other state.
 */
class CaptureSourceTest {
    @Test
    fun knownSourcesPassThrough() {
        assertEquals("wake", captureSourceLabel("wake"))
        assertEquals("follow_up", captureSourceLabel("follow_up"))
        assertEquals("manual", captureSourceLabel("manual"))
    }

    @Test
    fun missingOrUnknownSourceBecomesUnknown() {
        assertEquals("unknown", captureSourceLabel(null))
        assertEquals("unknown", captureSourceLabel(""))
        assertEquals("unknown", captureSourceLabel("Wake"))
        assertEquals("unknown", captureSourceLabel("follow-up"))
        assertEquals("unknown", captureSourceLabel("سلام"))
    }
}
