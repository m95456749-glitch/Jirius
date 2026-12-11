package android.media
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicBoolean

class AudioAttributes {
    class Builder {
        fun setUsage(value: Int) = this
        fun setContentType(value: Int) = this
        fun build() = AudioAttributes()
    }
    companion object { const val USAGE_ASSISTANT = 1; const val CONTENT_TYPE_SPEECH = 1 }
}
class AudioFormat {
    class Builder {
        fun setEncoding(value: Int) = this
        fun setSampleRate(value: Int) = this
        fun setChannelMask(value: Int) = this
        fun build() = AudioFormat()
    }
    companion object { const val CHANNEL_OUT_MONO = 1; const val ENCODING_PCM_FLOAT = 1 }
}
class AudioTrack {
    class Builder {
        fun setAudioAttributes(value: AudioAttributes) = this
        fun setAudioFormat(value: AudioFormat) = this
        fun setTransferMode(value: Int) = this
        fun setBufferSizeInBytes(value: Int) = this
        fun build(): AudioTrack {
            if (failNextBuild.compareAndSet(true, false)) throw IllegalStateException("fake AudioTrack construction error")
            return AudioTrack()
        }
    }
    val playbackHeadPosition: Int get() = Int.MAX_VALUE
    fun play() {}
    fun pause() { pauses.incrementAndGet() }
    fun flush() { flushes.incrementAndGet() }
    fun stop() {}
    fun release() {}
    fun write(samples: FloatArray, offset: Int, size: Int, mode: Int): Int {
        writes.incrementAndGet()
        return size
    }
    companion object {
        const val MODE_STREAM = 1
        const val WRITE_BLOCKING = 1
        val pauses = AtomicInteger()
        val flushes = AtomicInteger()
        val writes = AtomicInteger()
        val failNextBuild = AtomicBoolean(false)
        fun getMinBufferSize(rate: Int, channels: Int, format: Int) = 1024
    }
}
