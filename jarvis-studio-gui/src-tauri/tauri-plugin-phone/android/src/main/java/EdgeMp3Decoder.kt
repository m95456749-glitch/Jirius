package com.jarvis.phone

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.SystemClock
import java.io.IOException
import java.nio.ByteBuffer

/** Decodes Edge's bounded 24 kHz mono MP3 response into the app's signed-16-bit PCM stream. */
internal object EdgeMp3Decoder {
    private const val EXPECTED_SAMPLE_RATE = 24_000
    private const val EXPECTED_CHANNELS = 1
    private const val MAX_MP3_BYTES = 1024 * 1024
    private const val DECODE_TIMEOUT_MS = 180_000L
    private const val DEQUEUE_TIMEOUT_US = 10_000L

    fun decode(
        mp3: ByteArray,
        isCurrent: () -> Boolean,
        onPcm: (ByteArray) -> Unit,
    ) {
        require(mp3.isNotEmpty() && mp3.size <= MAX_MP3_BYTES) {
            "Edge TTS returned an empty or oversized audio segment."
        }
        val source = InMemoryMediaDataSource(mp3)
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        var codecStarted = false
        try {
            extractor.setDataSource(source)
            val trackIndex = (0 until extractor.trackCount).firstOrNull { index ->
                extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw IOException("Android could not identify Edge TTS audio.")
            val inputFormat = extractor.getTrackFormat(trackIndex)
            val mime = inputFormat.getString(MediaFormat.KEY_MIME)
                ?: throw IOException("Edge TTS audio format is missing.")
            if (mime != "audio/mpeg") throw IOException("Android returned an unsupported Edge TTS audio format.")
            extractor.selectTrack(trackIndex)

            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(inputFormat, null, null, 0)
            codec.start()
            codecStarted = true

            var inputEnded = false
            var outputEnded = false
            val deadline = SystemClock.elapsedRealtime() + DECODE_TIMEOUT_MS
            val info = MediaCodec.BufferInfo()
            while (!outputEnded) {
                ensureActive(isCurrent)
                if (SystemClock.elapsedRealtime() > deadline) throw IOException("Edge TTS audio decoding timed out.")

                if (!inputEnded) {
                    val inputIndex = codec.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
                    if (inputIndex >= 0) {
                        val input = codec.getInputBuffer(inputIndex)
                            ?: throw IOException("Android audio decoder did not provide an input buffer.")
                        input.clear()
                        val sampleSize = extractor.readSampleData(input, 0)
                        if (sampleSize < 0) {
                            codec.queueInputBuffer(
                                inputIndex,
                                0,
                                0,
                                0L,
                                MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                            )
                            inputEnded = true
                        } else {
                            codec.queueInputBuffer(
                                inputIndex,
                                0,
                                sampleSize,
                                extractor.sampleTime.coerceAtLeast(0L),
                                0,
                            )
                            extractor.advance()
                        }
                    }
                }

                val outputIndex = codec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
                when {
                    outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        validatePcmFormat(codec.outputFormat)
                    }
                    outputIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> Unit
                    outputIndex >= 0 -> {
                        try {
                            val format = codec.outputFormat
                            validatePcmFormat(format)
                            if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                                val output = codec.getOutputBuffer(outputIndex)
                                    ?: throw IOException("Android audio decoder returned an empty buffer.")
                                val view: ByteBuffer = output.duplicate().apply {
                                    position(info.offset)
                                    limit(info.offset + info.size)
                                }
                                val pcm = ByteArray(info.size)
                                view.get(pcm)
                                if (pcm.size % 2 != 0) throw IOException("Edge TTS decoded an incomplete PCM frame.")
                                ensureActive(isCurrent)
                                onPcm(pcm)
                            }
                            outputEnded = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        } finally {
                            codec.releaseOutputBuffer(outputIndex, false)
                        }
                    }
                }
            }
        } finally {
            if (codecStarted) try { codec?.stop() } catch (_: Throwable) { }
            try { codec?.release() } catch (_: Throwable) { }
            try { extractor.release() } catch (_: Throwable) { }
            try { source.close() } catch (_: Throwable) { }
        }
    }

    private fun validatePcmFormat(format: MediaFormat) {
        val sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        val encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
            format.getInteger(MediaFormat.KEY_PCM_ENCODING)
        } else {
            AudioFormat.ENCODING_PCM_16BIT
        }
        if (sampleRate != EXPECTED_SAMPLE_RATE || channels != EXPECTED_CHANNELS || encoding != AudioFormat.ENCODING_PCM_16BIT) {
            throw IOException("Edge TTS audio did not decode to 24 kHz mono 16-bit PCM.")
        }
    }

    private fun ensureActive(isCurrent: () -> Boolean) {
        if (Thread.currentThread().isInterrupted || !isCurrent()) throw InterruptedException("Edge TTS was stopped.")
    }

    private class InMemoryMediaDataSource(private val bytes: ByteArray) : MediaDataSource() {
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position < 0L || offset < 0 || size < 0 || offset + size > buffer.size) return -1
            if (size == 0) return 0
            if (position >= bytes.size.toLong()) return -1
            val count = minOf(size, bytes.size - position.toInt())
            System.arraycopy(bytes, position.toInt(), buffer, offset, count)
            return count
        }

        override fun getSize(): Long = bytes.size.toLong()

        override fun close() = Unit
    }
}
