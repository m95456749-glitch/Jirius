package com.jarvis.phone

/**
 * Thermal and resource governor for the Redmi 13X (8 GB RAM, Android 14 / HyperOS).
 *
 * Reads the platform's thermal status and battery temperature and lowers the app's
 * duty cycle before Android has to throttle the whole process:
 *   - wake-word / VAD polling duty cycle is stretched,
 *   - conversation history sent to the model is trimmed,
 *   - non-essential background work (preview transcription, history sync) is skipped.
 *
 * The pure policy lives here (no Android imports) so the thresholds and the derived
 * duty cycle are unit-testable; the caller passes the two platform readings in.
 */
data class ThermalReading(
    /** `PowerManager.THERMAL_STATUS_NONE(0)` .. `THERMAL_STATUS_SHUTDOWN(6)`; -1 unknown. */
    val thermalStatus: Int,
    /** Battery temperature in °C, or null when unavailable. */
    val batteryTempC: Float?,
) {
    companion object {
        /** PowerManager.THERMAL_STATUS_MODERATE, used as the throttle threshold. */
        const val MODERATE = 2
        /** The battery temperature at which the app begins to back off. */
        const val HOT_BATTERY_C = 40.0f
        val UNKNOWN = ThermalReading(-1, null)
    }
}

/** What the app should do at the current thermal level. All fields are bounded. */
data class ResourcePolicy(
    /** Multiplier applied to wake-word / VAD polling intervals (>= 1.0). */
    val pollingDelayMultiplier: Float,
    /** How many recent conversation turns to send to the model (trimmed when hot). */
    val historyTurns: Int,
    /** Whether model/audio previews (provisional transcription while listening) run. */
    val allowPreviews: Boolean,
    /** Whether non-essential background work (memory sync, telemetry polling) runs. */
    val allowBackgroundSync: Boolean,
    /** Whether wake-word listening should keep running (false only at meltdown). */
    val allowWakeListening: Boolean,
    /** Human-readable tier for logs/telemetry. */
    val tier: String,
) {
    companion object {
        /** The default healthy-device policy: no throttling beyond normal bounds. */
        val NORMAL = ResourcePolicy(
            pollingDelayMultiplier = 1.0f,
            historyTurns = 8,
            allowPreviews = true,
            allowBackgroundSync = true,
            allowWakeListening = true,
            tier = "normal",
        )
    }
}

object ThermalGuard {
    /**
     * Derive a [ResourcePolicy] from one [ThermalReading]. The thresholds mirror the
     * brief: throttle at THERMAL_STATUS_MODERATE (2) or a 40 °C battery.
     */
    fun policyFor(reading: ThermalReading): ResourcePolicy {
        val temp = reading.batteryTempC
        val severe = reading.thermalStatus >= 4 /* SEVERE */ || (temp != null && temp >= 45f)
        val moderate = reading.thermalStatus >= ThermalReading.MODERATE ||
            (temp != null && temp >= ThermalReading.HOT_BATTERY_C)
        val emergency = reading.thermalStatus >= 5 /* EMERGENCY */ || (temp != null && temp >= 48f)
        return when {
            emergency -> ResourcePolicy(
                pollingDelayMultiplier = 4.0f,
                historyTurns = 4,
                allowPreviews = false,
                allowBackgroundSync = false,
                allowWakeListening = false,
                tier = "emergency",
            )
            severe -> ResourcePolicy(
                pollingDelayMultiplier = 2.5f,
                historyTurns = 4,
                allowPreviews = false,
                allowBackgroundSync = false,
                allowWakeListening = true,
                tier = "severe",
            )
            moderate -> ResourcePolicy(
                pollingDelayMultiplier = 1.75f,
                historyTurns = 6,
                allowPreviews = false,
                allowBackgroundSync = false,
                allowWakeListening = true,
                tier = "moderate",
            )
            else -> ResourcePolicy.NORMAL
        }
    }

    /**
     * Scale a base interval (ms) by the policy's multiplier, staying bounded so a
     * throttled loop never sleeps unboundedly. Pure arithmetic.
     */
    fun scaleDelay(baseMs: Long, policy: ResourcePolicy): Long {
        val scaled = (baseMs * policy.pollingDelayMultiplier).toLong()
        return scaled.coerceIn(baseMs, baseMs * 5)
    }
}
