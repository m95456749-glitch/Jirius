package com.jarvis.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/** Android route and focus callbacks run on main, as does PhonePlugin's speech queue. */
internal class AndroidSpeechAudioBackend(context: Context) : SpeechAudioBackend {
    private val app = context.applicationContext
    private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())
    private var request: AudioFocusRequest? = null
    private var listener: AudioManager.OnAudioFocusChangeListener? = null
    private var receiver: BroadcastReceiver? = null

    override fun requestFocus(onLoss: () -> Unit): Boolean {
        // Do not start speech while Android reports an active cellular or VoIP call.
        if (audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION ||
            audio.mode == AudioManager.MODE_RINGTONE) return false
        val focus = AudioManager.OnAudioFocusChangeListener { change ->
            if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ||
                change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                main.post { onLoss() }
            }
        }
        listener = focus
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(focus, main)
                .build()
            request = focusRequest
            audio.requestAudioFocus(focusRequest)
        } else {
            @Suppress("DEPRECATION")
            audio.requestAudioFocus(focus, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        }
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            listener = null
            request = null
            return false
        }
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
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) request?.let { audio.abandonAudioFocusRequest(it) }
            else {
                @Suppress("DEPRECATION")
                listener?.let { audio.abandonAudioFocus(it) }
            }
        } finally {
            listener = null
            request = null
        }
    }
}
