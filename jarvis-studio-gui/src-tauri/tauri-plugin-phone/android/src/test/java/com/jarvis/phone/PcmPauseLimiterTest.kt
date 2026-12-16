package com.jarvis.phone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertArrayEquals
import org.junit.Test

class PcmPauseLimiterTest {
    @Test fun capsSilenceAcrossDecoderCallbacks() {
        val limiter = PcmPauseLimiter()
        assertEquals(3840, limiter.process(ByteArray(4000)).size)
        assertEquals(0, limiter.process(ByteArray(4000)).size)
        assertEquals(0, limiter.process(ByteArray(4000)).size)
        val voiced = byteArrayOf(120, 20, 40, 10)
        assertArrayEquals(voiced, limiter.process(voiced))
        assertEquals(3840, limiter.process(ByteArray(12000)).size)
    }
    @Test fun capsDigitalCommaSilenceBelowOneHundredMilliseconds() {
        val sampleRate = 16000
        val output = PcmPauseLimiter(sampleRate).process(ByteArray(sampleRate * 2))
        assertEquals(80, output.size / 2 * 1000 / sampleRate)
    }
    @Test fun neverShortensVoicedFrames() {
        val pcm = ByteArray(48000) { index -> if (index % 2 == 0) 40 else 0 }
        assertArrayEquals(pcm, PcmPauseLimiter().process(pcm))
    }
    @Test fun preservesShortHumanPausesAndVoicedAudio() {
        val pcm = byteArrayOf(120, 20) + ByteArray(2400) + byteArrayOf(80, 15)
        assertArrayEquals(pcm, PcmPauseLimiter().process(pcm))
    }
}
