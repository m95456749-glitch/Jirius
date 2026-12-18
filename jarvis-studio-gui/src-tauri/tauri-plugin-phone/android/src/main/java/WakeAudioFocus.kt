package com.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build

/**
 * Short-lived exclusive audio focus for the wake→STT window: right after the local
 * «جانم» acknowledgement the service-owned Android recognizer owns the audio path until
 * it answers. No focus is held while merely listening for "Hey Nex", and calls/ringtone
 * are never interrupted (the same refusal rule as the speech backend).
 */
internal class WakeAudioFocus(context: Context) {
    private val audio = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var request: AudioFocusRequest? = null
    private var listener: AudioManager.OnAudioFocusChangeListener? = null
    private var legacy = false

    fun acquire(onLoss: () -> Unit): Boolean {
        release()
        if (audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION ||
            audio.mode == AudioManager.MODE_RINGTONE) return false
        val focus = AudioManager.OnAudioFocusChangeListener { change ->
            if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) onLoss()
        }
        listener = focus
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setOnAudioFocusChangeListener(focus)
                .build()
            this.request = request
            audio.requestAudioFocus(request)
        } else {
            legacy = true
            @Suppress("DEPRECATION")
            audio.requestAudioFocus(focus, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        }
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            listener = null
            request = null
            legacy = false
            return false
        }
        return true
    }

    fun release() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) request?.let { audio.abandonAudioFocusRequest(it) }
            else if (legacy) {
                @Suppress("DEPRECATION")
                listener?.let { audio.abandonAudioFocus(it) }
            }
        } catch (_: RuntimeException) {
        } finally {
            listener = null
            request = null
            legacy = false
        }
    }
}
