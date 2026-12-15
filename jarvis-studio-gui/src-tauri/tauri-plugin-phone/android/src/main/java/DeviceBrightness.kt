package com.jarvis.phone

/** Relative brightness in percentage points, without changing permissions or bypassing OS policy. */
internal object DeviceBrightness {
    fun step(current255: Int, increase: Boolean, requestedStep: Int): Int {
        val current = (current255.coerceIn(0, 255) * 100 + 127) / 255
        val delta = if (requestedStep > 0) requestedStep.coerceAtMost(100) else 10
        return (current + if (increase) delta else -delta).coerceIn(1, 100)
    }
}
