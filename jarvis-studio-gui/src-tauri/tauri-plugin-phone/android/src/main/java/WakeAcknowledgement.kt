package com.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.SystemClock

/** Preloaded 0.515 s bundled Dilara Persian «جانم؟»; no network, TTS initialization or second mic.
 * The recognizer masks this short playback to avoid hearing its own acknowledgement. */
internal class WakeAcknowledgement(private val context: Context, resourceId: Int = R.raw.janam) {
    @Volatile private var until = 0L
    @Volatile private var active = false
    val playing: Boolean get() = active && SystemClock.elapsedRealtime() < until
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    private var onFinished: ((Boolean) -> Unit)? = null
    private val watchdog = Runnable { finish(false) }
    private fun finish(ok: Boolean) {
        active = false
        until = 0L
        handler.removeCallbacks(watchdog)
        val callback = onFinished
        onFinished = null
        // Completion is the sequencing barrier: silence/reset the player before the
        // caller is allowed to create SpeechRecognizer and open the microphone.
        silence()
        callback?.invoke(ok)
    }
    private val player: MediaPlayer? = try {
        MediaPlayer().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            context.resources.openRawResourceFd(resourceId).use { setDataSource(it.fileDescriptor, it.startOffset, it.length) }
            setOnCompletionListener { finish(true) }
            setOnErrorListener { _, _, _ -> finish(false); true }
            prepare()
        }
    } catch (error: Exception) {
        android.util.Log.w("NexWake", "Local acknowledgement unavailable", error)
        null
    }

    fun play(completed: ((Boolean) -> Unit)? = null): Boolean = try {
        onFinished = completed
        val audio = player
        if (audio == null) { finish(false); false } else {
            active = true
            until = SystemClock.elapsedRealtime() + audio.duration + 1_000L
            audio.seekTo(0)
            audio.start()
            WakeHaptics.pulse(context)
            handler.removeCallbacks(watchdog)
            handler.postDelayed(watchdog, audio.duration + 1_000L)
            true
        }
    } catch (_: Exception) { finish(false); false }

    /** Pause and reset the local clip before the recognizer opens the microphone. No
     *  completion callback is fired: the wake chain continues explicitly from the caller. */
    fun silence() {
        handler.removeCallbacks(watchdog)
        onFinished = null
        active = false
        until = 0L
        try {
            val audio = player ?: return
            if (audio.isPlaying) {
                audio.pause()
                audio.seekTo(0)
            }
        } catch (_: Exception) { }
    }

    fun release() { onFinished = null; finish(false); try { player?.release() } catch (_: Exception) {} }
}
