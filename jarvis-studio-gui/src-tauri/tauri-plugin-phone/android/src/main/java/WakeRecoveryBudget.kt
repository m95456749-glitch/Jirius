package com.jarvis.phone

/** Bound hardware-error retries, not the lifetime of a healthy user-enabled listener.
 * A successful reopen does not reset this budget until 30s of real PCM progress. */
internal class WakeRecoveryBudget {
    private var failures = 0
    private var healthySince: Long? = null
    fun progress(now: Long) {
        val since = healthySince
        if (since == null) healthySince = now
        else if (now - since >= 30_000L) failures = 0
    }
    fun failureDelayMs(): Long? {
        healthySince = null
        if (failures >= 3) return null
        return 500L shl failures++
    }
}

/** READ_BLOCKING should make progress. An OEM returning zero must not busy-spin. */
internal class WakeReadProgress {
    private var emptyReads = 0
    fun accept(samples: Int): Boolean {
        if (samples < 0) return false
        emptyReads = if (samples == 0) emptyReads + 1 else 0
        return emptyReads < 3
    }
}

/** Detects a positive-length but digitally silent startup stream after a re-arm.
 * A single non-zero sample within the probe window is enough to prove PCM activity. */
internal class StartupAudioSignalGuard(private val probeWindowMs: Long = 750L) {
    private var nonZeroSeen = false

    fun shouldRecreate(elapsedMs: Long, samples: ShortArray, length: Int): Boolean {
        for (i in 0 until length.coerceIn(0, samples.size)) {
            if (samples[i].toInt() != 0) {
                nonZeroSeen = true
                break
            }
        }
        return elapsedMs >= probeWindowMs && !nonZeroSeen
    }
}
