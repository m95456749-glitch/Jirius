package com.jarvis.phone

import kotlin.math.sqrt

/** Pure PCM/VAD policy, kept Android-free for deterministic JVM tests. */
internal class AudioCaptureVad(
    private val sampleRate: Int = 16_000,
    private val trailingSilenceMs: Long = 1_500L,
    private val minimumRms: Float = 0.0025f,
    private val noiseMultiplier: Float = 1.5f,
    private val calibrationFrames: Int = 8,
    private val minimumSpeechFrames: Int = 2,
    private val maxDurationMs: Long = 25_000L,
) {
    private val calibration = ArrayList<Float>(calibrationFrames)
    private var floor = 0.003f
    private var loudRun = 0
    private var silenceSamples = 0L
    private var elapsedSamples = 0L
    private var speechFrames = 0
    var speechStarted: Boolean = false
        private set
    var ended: Boolean = false
        private set

    fun accept(pcm: ShortArray, count: Int = pcm.size): Boolean {
        if (ended || count <= 0) return ended
        val n = count.coerceAtMost(pcm.size)
        var sum = 0.0
        for (i in 0 until n) {
            val sample = pcm[i] / 32768.0
            sum += sample * sample
        }
        val rms = sqrt(sum / n).toFloat()
        elapsedSamples += n
        // EXPERIMENT ONLY (trade-off measurement, reverted): ignore loud frames as floor evidence
        if (!speechStarted && calibration.size < calibrationFrames && rms > 0f && rms <= 0.06f) {
            calibration += rms
            floor = calibration.sorted().let { it[(it.size - 1) / 4] }.coerceAtLeast(0.002f)
        }
        val threshold = maxOf(minimumRms, floor * noiseMultiplier)
        val loud = rms >= threshold
        if (loud) {
            loudRun++
            silenceSamples = 0
            if (loudRun >= minimumSpeechFrames) {
                speechStarted = true
                speechFrames++
            }
        } else {
            loudRun = 0
            if (speechStarted) silenceSamples += n
            else if (calibration.size >= calibrationFrames) {
                // Slowly follow ambient changes, but never let one loud frame raise the floor.
                floor = (floor * 0.98f + rms * 0.02f).coerceAtLeast(0.002f)
            }
        }
        val trailing = silenceSamples * 1000L / sampleRate
        val total = elapsedSamples * 1000L / sampleRate
        ended = (speechStarted && trailing >= trailingSilenceMs) ||
            (!speechStarted && total >= 5_000L) || total >= maxDurationMs
        return ended
    }

    fun trailingSilenceMillis(): Long = silenceSamples * 1000L / sampleRate
}

internal class CapturePreRollBuffer(private val capacity: Int) {
    private val samples = ShortArray(capacity)
    private var next = 0
    private var full = false
    @Synchronized fun add(pcm: ShortArray, count: Int = pcm.size) {
        for (i in 0 until count.coerceAtMost(pcm.size)) {
            samples[next] = pcm[i]
            next = (next + 1) % capacity
            if (next == 0) full = true
        }
    }
    @Synchronized fun snapshot(): ShortArray = if (full) {
        samples.copyOfRange(next, capacity) + samples.copyOfRange(0, next)
    } else samples.copyOfRange(0, next)
}

internal object AudioCaptureFormat {
    const val SAMPLE_RATE = 16_000
    const val CHANNELS = 1
    const val BITS_PER_SAMPLE = 16
    const val CHUNK_SAMPLES = 1_280 // 80 ms
    const val PRE_ROLL_MS = 1_500
    const val TRAILING_SILENCE_MS = 1_500L
}
