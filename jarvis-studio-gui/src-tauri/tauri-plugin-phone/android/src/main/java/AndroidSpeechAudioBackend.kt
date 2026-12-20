package com.jarvis.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/** Avoids system focus handoffs; route/noisy callbacks are marshalled to the main speech queue. */
internal class AndroidSpeechAudioBackend(context: Context) : SpeechAudioBackend {
    private val app = context.applicationContext
    private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())
    private var receiver: BroadcastReceiver? = null

    @Suppress("UNUSED_PARAMETER")
    override fun requestFocus(onLoss: () -> Unit): Boolean {
        // PCM speech must not seize/abandon global focus: HyperOS can resume unrelated
        // media when a transient focus lease ends. Keep call-mode protection, but let
        // AudioTrack's USAGE_ASSISTANT attributes route our output without focus events.
        if (audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION ||
            audio.mode == AudioManager.MODE_RINGTONE) return false
        return true
    }

    override fun registerNoisy(onNoisy: () -> Unit) {
        val current = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) main.post { onNoisy() }
            }
        }
        ContextCompat.registerReceiver(app, current, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = current
    }

    override fun unregisterNoisy() {
        receiver?.let {
            try { app.unregisterReceiver(it) } catch (_: IllegalArgumentException) { }
        }
        receiver = null
    }

    override fun abandonFocus() {
        // requestFocus intentionally creates no system focus lease.
    }
}
