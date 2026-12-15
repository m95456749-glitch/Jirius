package com.jarvis.phone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertArrayEquals
import org.junit.Test

class PcmPauseLimiterTest {
    @Test fun capsSilenceAcrossDecoderCallbacks() {
        val limiter = PcmPauseLimiter()
        assertEquals(4000, limiter.process(ByteArray(4000)).size)
        assertEquals(3200, limiter.process(ByteArray(4000)).size)
        assertEquals(0, limiter.process(ByteArray(4000)).size)
        val voiced = byteArrayOf(120, 20, 40, 10)
        assertArrayEquals(voiced, limiter.process(voiced))
        assertEquals(7200, limiter.process(ByteArray(12000)).size)
    }
    @Test fun preservesShortHumanPausesAndVoicedAudio() {
        val pcm = byteArrayOf(120, 20) + ByteArray(2400) + byteArrayOf(80, 15)
        assertArrayEquals(pcm, PcmPauseLimiter().process(pcm))
    }
}
