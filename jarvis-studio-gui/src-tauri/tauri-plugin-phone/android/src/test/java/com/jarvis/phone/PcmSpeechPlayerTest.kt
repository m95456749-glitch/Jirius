package com.jarvis.phone

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PcmSpeechPlayerTest {
    private class FakeSink : PcmAudioSink {
        val written = mutableListOf<Byte>()
        val framesPlayed = AtomicLong(0)
        val wrote = CountDownLatch(1)
        @Volatile var released = false

        override fun play() = Unit
        override fun write(bytes: ByteArray, offset: Int, length: Int): Int {
            synchronized(written) { for (i in offset until offset + length) written += bytes[i] }
            wrote.countDown()
            return length
        }
        override fun playbackHeadFrames(): Long = framesPlayed.get()
        override fun stop() { }
        override fun release() { released = true }
    }

    private class BlockingSink : PcmAudioSink {
        val entered = CountDownLatch(1)
        val unblock = CountDownLatch(1)
        val releaseDone = CountDownLatch(1)
        @Volatile var released = false
        override fun play() = Unit
        override fun write(bytes: ByteArray, offset: Int, length: Int): Int {
            entered.countDown()
            try { unblock.await() } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
            return 0
        }
        override fun playbackHeadFrames(): Long = 0
        override fun stop() { unblock.countDown() }
        override fun release() {
            released = true
            releaseDone.countDown()
        }
    }

    @Test
    fun `acknowledges chunks after write and completes only when audio drains`() {
        val sink = FakeSink()
        val completed = CountDownLatch(1)
        val chunkAck = CountDownLatch(2)
        var completionError: String? = null
        var chunkAccepted = true
        val player = PcmSpeechPlayer(sink) { error ->
            completionError = error
            completed.countDown()
        }

        assertTrue(player.start())
        assertTrue(player.enqueue(byteArrayOf(1, 0, 2, 0)) { ok, _ ->
            chunkAccepted = chunkAccepted && ok
            chunkAck.countDown()
        })
        assertTrue(sink.wrote.await(1, TimeUnit.SECONDS))
        assertTrue(player.enqueue(byteArrayOf(3, 0, 4, 0)) { ok, _ ->
            chunkAccepted = chunkAccepted && ok
            chunkAck.countDown()
        })
        assertTrue(chunkAck.await(1, TimeUnit.SECONDS))
        assertTrue(chunkAccepted)
        assertTrue(player.finish())
        assertFalse(completed.await(30, TimeUnit.MILLISECONDS))

        assertEquals(260, PcmSpeechPlayer.DAC_PREROLL_MS)
        val preRollFrames = PcmSpeechPlayer.SAMPLE_RATE * PcmSpeechPlayer.DAC_PREROLL_MS / 1_000
        sink.framesPlayed.set((preRollFrames + 4).toLong())
        assertTrue(completed.await(1, TimeUnit.SECONDS))
        assertTrue(player.awaitStopped(1_000))
        assertEquals(null, completionError)
        assertTrue(sink.released)
        synchronized(sink.written) {
            val prerollBytes = PcmSpeechPlayer.SAMPLE_RATE * PcmSpeechPlayer.DAC_PREROLL_MS / 1_000 * 2
            assertEquals(List(prerollBytes) { 0.toByte() } + listOf<Byte>(1, 0, 2, 0, 3, 0, 4, 0), sink.written)
        }
    }

    @Test
    fun `synthesis failure is reported only after already queued PCM drains`() {
        val sink = FakeSink()
        val completed = CountDownLatch(1)
        val chunkAck = CountDownLatch(1)
        var chunkAccepted = false
        var completionError: String? = null
        val player = PcmSpeechPlayer(sink) { error ->
            completionError = error
            completed.countDown()
        }

        assertTrue(player.start())
        assertTrue(player.enqueue(byteArrayOf(1, 0, 2, 0)) { ok, _ ->
            chunkAccepted = ok
            chunkAck.countDown()
        })
        assertTrue(sink.wrote.await(1, TimeUnit.SECONDS))
        assertTrue(chunkAck.await(1, TimeUnit.SECONDS))
        assertTrue(chunkAccepted)
        assertTrue(player.finish("Edge TTS failed after this audio."))
        assertFalse(completed.await(30, TimeUnit.MILLISECONDS))
        synchronized(sink.written) {
            val prerollBytes = PcmSpeechPlayer.SAMPLE_RATE * PcmSpeechPlayer.DAC_PREROLL_MS / 1_000 * 2
            assertEquals(List(prerollBytes) { 0.toByte() } + listOf<Byte>(1, 0, 2, 0), sink.written)
        }

        val prerollFrames = PcmSpeechPlayer.SAMPLE_RATE * PcmSpeechPlayer.DAC_PREROLL_MS / 1_000
        sink.framesPlayed.set((prerollFrames + 2).toLong())
        assertTrue(completed.await(1, TimeUnit.SECONDS))
        assertTrue(player.awaitStopped(1_000))
        assertEquals("Edge TTS failed after this audio.", completionError)
    }

    @Test
    fun `rejects incomplete frames and data after finish`() {
        val sink = FakeSink()
        val player = PcmSpeechPlayer(sink) { }
        assertTrue(player.start())
        assertFalse(player.enqueue(byteArrayOf(1), { _, _ -> }))
        assertTrue(player.finish())
        assertFalse(player.enqueue(byteArrayOf(1, 0), { _, _ -> }))
        player.stop()
    }

    @Test
    fun `rejects buffers beyond the bounded PCM queue`() {
        val sink = FakeSink()
        val player = PcmSpeechPlayer(sink) { }
        assertTrue(player.start())
        assertFalse(player.enqueue(ByteArray(512 * 1024 + 2)) { _, _ -> })
        player.stop()
    }

    @Test
    fun `stop fails an in-flight chunk and releases the sink`() {
        val sink = BlockingSink()
        val rejected = CountDownLatch(1)
        var accepted = true
        val player = PcmSpeechPlayer(sink) { }
        assertTrue(player.start())
        assertTrue(player.enqueue(byteArrayOf(1, 0)) { ok, _ ->
            accepted = ok
            rejected.countDown()
        })
        assertTrue(sink.entered.await(1, TimeUnit.SECONDS))
        player.stop()
        assertTrue(rejected.await(1, TimeUnit.SECONDS))
        assertTrue(sink.releaseDone.await(1, TimeUnit.SECONDS))
        assertTrue(player.awaitStopped(1_000))
        assertFalse(accepted)
        assertTrue(sink.released)
    }
    @Test
    fun `native lookahead queues next audio without waiting for prior AudioTrack write`() {
        val sink = BlockingSink()
        val player = PcmSpeechPlayer(sink) { }
        assertTrue(player.start())
        try {
            assertTrue(player.enqueueBlocking(byteArrayOf(1, 0)))
            assertTrue(sink.entered.await(1, TimeUnit.SECONDS))
            // Sink is still blocked: the next producer chunk must nevertheless queue.
            assertTrue(player.enqueueBlocking(byteArrayOf(2, 0), 100))
            assertFalse(player.enqueueBlocking(byteArrayOf(1), 100))
        } finally { player.stop() }
        assertTrue(player.awaitStopped(1_000))
    }

    @Test
    fun `full native lookahead times out and stop unblocks the producer`() {
        val sink = BlockingSink()
        val player = PcmSpeechPlayer(sink) { }
        assertTrue(player.start())
        assertTrue(player.enqueueBlocking(ByteArray(512 * 1024)))
        assertTrue(sink.entered.await(1, TimeUnit.SECONDS))
        assertFalse(player.enqueueBlocking(byteArrayOf(1, 0), 10))
        val exited = CountDownLatch(1)
        val producer = Thread {
            try { assertFalse(player.enqueueBlocking(byteArrayOf(1, 0))) }
            finally { exited.countDown() }
        }
        producer.start()
        player.stop()
        assertTrue(exited.await(1, TimeUnit.SECONDS))
        producer.join(1_000)
        assertTrue(player.awaitStopped(1_000))
    }

}
