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

/** Owns one transient focus grant and route/noisy callbacks for a speech conversation. */
internal class AndroidSpeechAudioBackend(context: Context) : SpeechAudioBackend {
    private val app = context.applicationContext
    private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())
    private var receiver: BroadcastReceiver? = null
    private var focusRequest: AudioFocusRequest? = null
    private var focusListener: AudioManager.OnAudioFocusChangeListener? = null
    private var legacyFocusHeld = false

    override fun requestFocus(onLoss: () -> Unit): Boolean {
        if (audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION ||
            audio.mode == AudioManager.MODE_RINGTONE) return false
        val listener = AudioManager.OnAudioFocusChangeListener { change ->
            if (change == AudioManager.AUDIOFOCUS_LOSS ||
                change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ||
                change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) main.post { onLoss() }
        }
        focusListener = listener
        val granted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setAcceptsDelayedFocusGain(false)
                .setOnAudioFocusChangeListener(listener, main)
                .build()
            focusRequest = request
            audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        } else {
            audio.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .also { legacyFocusHeld = it == AudioManager.AUDIOFOCUS_REQUEST_GRANTED } == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }
        if (!granted) {
            focusRequest = null
            focusListener = null
            legacyFocusHeld = false
        }
        return granted
    }

    override fun registerNoisy(onNoisy: () -> Unit) {
        if (receiver != null) return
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { try { audio.abandonAudioFocusRequest(it) } catch (_: RuntimeException) { } }
        } else if (legacyFocusHeld) {
            focusListener?.let { try { audio.abandonAudioFocus(it) } catch (_: RuntimeException) { } }
        }
        focusRequest = null
        focusListener = null
        legacyFocusHeld = false
    }
}
