package com.jarvis.phone

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings

internal object WakeHaptics {
    const val DURATION_MS = 45L
    const val AMPLITUDE = 35 // subtle on amplitude-capable devices, never maximum intensity

    /** One pulse on actual local acknowledgement playback, shared by PhonePlugin
     * and the background wake service. Respect the user's system haptic preference. */
    @Suppress("DEPRECATION")
    fun pulse(context: Context) {
        try {
            if (Settings.System.getInt(context.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) == 0) return
            val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            if (!vibrator.hasVibrator()) return
            if (Build.VERSION.SDK_INT >= 26) {
                val amplitude = if (vibrator.hasAmplitudeControl()) AMPLITUDE else VibrationEffect.DEFAULT_AMPLITUDE
                vibrator.vibrate(VibrationEffect.createOneShot(DURATION_MS, amplitude))
            } else vibrator.vibrate(DURATION_MS)
        } catch (_: RuntimeException) { /* Haptics never block wake capture or janam. */ }
    }
}
