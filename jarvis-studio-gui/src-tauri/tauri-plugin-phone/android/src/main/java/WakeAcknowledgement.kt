package com.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.SystemClock

/** Preloaded 0.41 s Persian «جانم؟»; no network, TTS initialization or second mic.
 * The recognizer masks this short playback to avoid hearing its own acknowledgement. */
internal class WakeAcknowledgement(context: Context) {
    @Volatile private var until = 0L
    val playing: Boolean get() = SystemClock.elapsedRealtime() < until
    private val player: MediaPlayer? = try {
        MediaPlayer().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            context.assets.openFd("voice/janam.wav").use { setDataSource(it.fileDescriptor, it.startOffset, it.length) }
            prepare()
        }
    } catch (error: Exception) {
        android.util.Log.w("NexWake", "Local acknowledgement unavailable", error)
        null
    }

    fun play(): Boolean = try {
        val audio = player
        if (audio == null) false else {
            until = SystemClock.elapsedRealtime() + audio.duration + 120L
            audio.seekTo(0)
            audio.start()
            true
        }
    } catch (_: Exception) { until = 0L; false }

    fun release() { until = 0L; try { player?.release() } catch (_: Exception) {} }
}
