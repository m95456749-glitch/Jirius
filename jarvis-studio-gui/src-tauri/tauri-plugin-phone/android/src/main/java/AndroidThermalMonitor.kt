package com.jarvis.phone

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import java.util.concurrent.atomic.AtomicReference

/**
 * Reads the device's thermal status and battery temperature and exposes the derived
 * [ResourcePolicy]. Every platform call is wrapped: an OEM that throws from a
 * PowerManager/BatteryManager method must degrade to "normal", not crash the service.
 *
 * The cached reading is refreshed at most every [REFRESH_MS] so a 1.5 s HUD poll does
 * not hit the binder on every tick.
 */
class AndroidThermalMonitor(context: Context) {
    companion object {
        private const val TAG = "NexThermal"
        private const val REFRESH_MS = 5_000L
    }

    private val app = context.applicationContext
    private val power by lazy { app.getSystemService(Context.POWER_SERVICE) as? PowerManager }
    private val cached = AtomicReference<ThermalReading>(ThermalReading.UNKNOWN)
    @Volatile private var lastRefreshAtMs = 0L

    /** The current reading, refreshed from the platform if stale. Never throws. */
    fun reading(): ThermalReading {
        val now = System.currentTimeMillis()
        if (now - lastRefreshAtMs < REFRESH_MS) return cached.get()
        val fresh = readPlatform()
        cached.set(fresh)
        lastRefreshAtMs = now
        return fresh
    }

    /** The policy the app should follow right now. Never throws. */
    fun policy(): ResourcePolicy = ThermalGuard.policyFor(reading())

    private fun readPlatform(): ThermalReading {
        val status = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                power?.currentThermalStatus ?: -1
            } else {
                -1
            }
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "Thermal status unavailable", error)
            -1
        }
        val temp = try {
            // Sticky broadcast: registerReceiver(null, …) returns the last value without
            // starting a receiver, so no wakeups and nothing to unregister.
            val sticky = app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            if (sticky?.hasExtra(BatteryManager.EXTRA_TEMPERATURE) == true) {
                sticky.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
                    .takeIf { it != Int.MIN_VALUE }
                    ?.let { it / 10f }
            } else {
                null
            }
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "Battery temperature unavailable", error)
            null
        }
        return ThermalReading(status, temp)
    }
}
