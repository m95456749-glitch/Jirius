package com.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.SystemClock

/** Preloaded 0.515 s bundled Dilara Persian «جانم؟»; no network, TTS initialization or second mic.
 * The recognizer masks this short playback to avoid hearing its own acknowledgement. */
internal class WakeAcknowledgement(context: Context) {
    @Volatile private var until = 0L
    @Volatile private var active = false
    val playing: Boolean get() = active && SystemClock.elapsedRealtime() < until
    private val player: MediaPlayer? = try {
        MediaPlayer().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            context.assets.openFd("voice/janam.wav").use { setDataSource(it.fileDescriptor, it.startOffset, it.length) }
            setOnCompletionListener { active = false; until = 0L }
            setOnErrorListener { _, _, _ -> active = false; until = 0L; true }
            prepare()
        }
    } catch (error: Exception) {
        android.util.Log.w("NexWake", "Local acknowledgement unavailable", error)
        null
    }

    fun play(): Boolean = try {
        val audio = player
        if (audio == null) false else {
            active = true
            until = SystemClock.elapsedRealtime() + audio.duration + 1_000L
            audio.seekTo(0)
            audio.start()
            true
        }
    } catch (_: Exception) { active = false; until = 0L; false }

    fun release() { active = false; until = 0L; try { player?.release() } catch (_: Exception) {} }
}
