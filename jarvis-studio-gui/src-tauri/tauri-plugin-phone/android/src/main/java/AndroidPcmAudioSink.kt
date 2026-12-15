package com.jarvis.phone

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import kotlin.math.max

/** Android output for headerless 24 kHz mono signed 16-bit speech PCM. */
internal class AndroidPcmAudioSink : PcmAudioSink {
    private val track: AudioTrack
    @Volatile private var released = false

    init {
        val minimum = AudioTrack.getMinBufferSize(
            PcmSpeechPlayer.SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        require(minimum > 0) { "Android does not support 24 kHz mono PCM output." }
        val usage = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            AudioAttributes.USAGE_ASSISTANT else AudioAttributes.USAGE_MEDIA
        val audioAttributes = AudioAttributes.Builder()
            .setUsage(usage)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        val audioFormat = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(PcmSpeechPlayer.SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build()
        val created = AudioTrack.Builder()
            .setAudioAttributes(audioAttributes)
            .setAudioFormat(audioFormat)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(max(minimum * 2, PcmSpeechPlayer.SAMPLE_RATE * 2))
            .build()
        if (created.state != AudioTrack.STATE_INITIALIZED) {
            try { created.release() } catch (_: Throwable) { }
            throw IllegalStateException("Could not initialize Android PCM playback.")
        }
        track = created
    }

    override fun play() {
        check(!released) { "Android PCM output is already released." }
        track.play()
    }

    override fun write(bytes: ByteArray, offset: Int, length: Int): Int {
        check(!released) { "Android PCM output is already released." }
        return track.write(bytes, offset, length, AudioTrack.WRITE_BLOCKING)
    }

    override fun playbackHeadFrames(): Long = track.playbackHeadPosition.toLong() and 0xffffffffL

    @Synchronized
    override fun stop() {
        if (released) return
        try { track.pause() } catch (_: Throwable) { }
        try { track.flush() } catch (_: Throwable) { }
        try { track.stop() } catch (_: Throwable) { }
    }

    @Synchronized
    override fun release() {
        if (released) return
        released = true
        try { track.release() } catch (_: Throwable) { }
    }
}
