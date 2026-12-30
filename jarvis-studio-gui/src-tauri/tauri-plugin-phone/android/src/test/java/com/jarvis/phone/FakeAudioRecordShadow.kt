package com.jarvis.phone

import android.media.AudioRecord
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Test-only control surface for the Android AudioRecord hardware boundary.
 * Production code (NativeAudioCapture, AudioCaptureVad, WakeWordManager, WakeWordService) is untouched;
 * only the framework object that would read the microphone is replaced. Times are monotonic ms from origin.
 * The trace records state and timing only: never PCM samples, transcripts or payloads.
 */
internal object FakeMic {
    const val RATE = 16_000
    const val FRAME_SAMPLES = 1_280          // 80 ms, matches AudioCaptureFormat.CHUNK_SAMPLES
    const val FRAME_NS = 80_000_000L

    @Volatile var initFailures = 0            // constructor leaves AudioRecord STATE_UNINITIALIZED
    @Volatile var startFailures = 0           // startRecording throws (AudioRecord busy)
    @Volatile var firstFrameDelayMs = 0L      // delay before the first PCM frame after startRecording
    @Volatile var neverDeliverFrames = false  // read() blocks until stop(); no frame is ever delivered
    @Volatile var releaseDelayMs = 0L         // release() takes this long (previous recorder still draining)
    @Volatile var speechStartNs = Long.MAX_VALUE
    @Volatile var speechEndNs = Long.MAX_VALUE
    /** Optional scenario waveform: absolute monotonic ns -> sample in [-1, 1]. Null uses the default speech window. */
    @Volatile var sampleFn: ((Long) -> Double)? = null
    @Volatile var originNs = System.nanoTime()
    /** When set, scenario sample times start at this instant (frame 0) instead of the wall-clock startRecording time. */
    @Volatile var sampleBaseNs: Long? = null
    val trace = CopyOnWriteArrayList<String>()

    fun reset() {
        initFailures = 0; startFailures = 0; firstFrameDelayMs = 0L; neverDeliverFrames = false
        releaseDelayMs = 0L; speechStartNs = Long.MAX_VALUE; speechEndNs = Long.MAX_VALUE
        sampleFn = null; sampleBaseNs = null
        originNs = System.nanoTime(); trace.clear()
    }

    fun nowMs(): Long = (System.nanoTime() - originNs) / 1_000_000L
    fun mark(event: String) { trace.add("${nowMs()}ms $event") }
    fun speechWindow(startNs: Long, durationMs: Long) { speechStartNs = startNs; speechEndNs = startNs + durationMs * 1_000_000L }
}

@Implements(AudioRecord::class)
class FakeAudioRecordShadow {
    private var initialized = false
    private var recording = false
    private var stopRequested = false
    private var startNs = 0L
    private var frameIndex = 0L
    private var firstFrameMarked = false
    private var sampleBase = 0L

    @Implementation
    fun __constructor__(audioSource: Int, sampleRate: Int, channelConfig: Int, audioFormat: Int, bufferSizeInBytes: Int) {
        synchronized(FakeMic) {
            if (FakeMic.initFailures > 0) { FakeMic.initFailures--; initialized = false } else initialized = true
        }
        FakeMic.mark("AR_CTOR initialized=$initialized")
    }

    @Implementation
    fun getState(): Int = if (initialized) AudioRecord.STATE_INITIALIZED else AudioRecord.STATE_UNINITIALIZED

    @Implementation
    fun startRecording() {
        val busy = synchronized(FakeMic) { if (FakeMic.startFailures > 0) { FakeMic.startFailures--; true } else false }
        if (busy) { FakeMic.mark("AR_START_BUSY"); throw IllegalStateException("AudioRecord busy (test fake)") }
        recording = true
        startNs = System.nanoTime()
        sampleBase = FakeMic.sampleBaseNs ?: startNs
        FakeMic.mark("AR_RECORDING")   // READY: the recorder is RECORDING; no frame has been delivered yet
    }

    @Implementation
    fun getRecordingState(): Int = if (recording) AudioRecord.RECORDSTATE_RECORDING else AudioRecord.RECORDSTATE_STOPPED

    @Implementation
    fun read(audioData: ShortArray, offsetInShorts: Int, sizeInShorts: Int, readMode: Int): Int {
        if (!recording) return 0
        if (FakeMic.neverDeliverFrames) {
            while (!stopRequested) Thread.sleep(10)
            return 0
        }
        val due = startNs + FakeMic.firstFrameDelayMs * 1_000_000L + frameIndex * FakeMic.FRAME_NS
        while (!stopRequested) {
            val wait = due - System.nanoTime()
            if (wait <= 0) break
            Thread.sleep(minOf(wait / 1_000_000L, 10L).coerceAtLeast(1L))
        }
        if (stopRequested) return 0
        val count = minOf(sizeInShorts, FakeMic.FRAME_SAMPLES)
        for (j in 0 until count) {
            val tNs = due + j * 1_000_000_000L / FakeMic.RATE
            val scenario = FakeMic.sampleFn
            if (scenario != null) {
                val sampleNs = sampleBase + FakeMic.firstFrameDelayMs * 1_000_000L + frameIndex * FakeMic.FRAME_NS + j * 1_000_000_000L / FakeMic.RATE
                audioData[offsetInShorts + j] = (scenario(sampleNs).coerceIn(-1.0, 1.0) * 32767.0).toInt().toShort()
                continue
            }
            audioData[offsetInShorts + j] = if (tNs >= FakeMic.speechStartNs && tNs < FakeMic.speechEndNs) {
                (java.lang.Math.sin(2.0 * java.lang.Math.PI * 220.0 * (tNs.toDouble() / 1e9)) * 6_000.0).toInt().toShort()
            } else {
                (((j * 37L + frameIndex * 11L) % 81L) - 40L).toInt().toShort() // room noise, not speech
            }
        }
        frameIndex++
        if (!firstFrameMarked) { firstFrameMarked = true; FakeMic.mark("AR_FIRST_FRAME") }
        return count
    }

    @Implementation
    fun stop() {
        stopRequested = true
        recording = false
        FakeMic.mark("AR_STOP")
    }

    @Implementation
    fun release() {
        FakeMic.mark("AR_RELEASE_BEGIN")
        if (FakeMic.releaseDelayMs > 0) Thread.sleep(FakeMic.releaseDelayMs)
        stopRequested = true
        recording = false
        initialized = false
        FakeMic.mark("AR_RELEASE_END")
    }

    companion object {
        @JvmStatic
        @Implementation
        fun getMinBufferSize(sampleRate: Int, channelConfig: Int, audioFormat: Int): Int = 5_120
    }
}
