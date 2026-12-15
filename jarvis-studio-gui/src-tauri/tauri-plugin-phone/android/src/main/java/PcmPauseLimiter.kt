package com.jarvis.phone

/** Streaming PCM16 mono silence cap for comma-containing Edge sentences. Only
 * near-digital silence (<=16/32768) is shortened, never voiced frames; state spans
 * decoder callbacks. 24 kHz * 150 ms = 3600 quiet frames. No sleep or buffering. */
internal class PcmPauseLimiter(sampleRate: Int = 24_000) {
    private val maxQuiet = sampleRate * 150 / 1000
    private var quiet = 0
    fun process(pcm: ByteArray): ByteArray {
        require(pcm.size % 2 == 0)
        val output = ByteArray(pcm.size)
        var written = 0
        for (i in pcm.indices step 2) {
            val sample = ((pcm[i].toInt() and 255) or (pcm[i + 1].toInt() shl 8)).toShort().toInt()
            if (kotlin.math.abs(sample) <= 16) {
                quiet++
                if (quiet > maxQuiet) { quiet = maxQuiet + 1; continue }
            } else quiet = 0
            output[written++] = pcm[i]
            output[written++] = pcm[i + 1]
        }
        return output.copyOf(written)
    }
}
