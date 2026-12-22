package com.jarvis.phone

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets

class EdgeTtsProtocolTest {
    @Test
    fun secMsGecV2MatchesThePublishedReferenceVectorAndFiveMinuteWindow() {
        val expected = "492D7694A183A45E-56E821F95D4579C5B7C7E33DC7303FF379EC36D510213555BBBB9EB17EF15876"
        assertEquals(expected, EdgeTtsAuth.generate(1_791_888_000L))
        assertEquals(expected, EdgeTtsAuth.generate(1_791_888_299L))
        assertFalse(expected == EdgeTtsAuth.generate(1_791_888_300L))
    }

    @Test
    fun ssmlEscapesUserTextAndUsesTheExactRequestedPersianVoice() {
        val message = EdgeTtsProtocol.ssmlMessage(
            requestId = "0123456789abcdef0123456789abcdef",
            voice = "fa-IR-FaridNeural",
            text = "الف & <ب> \"ج\"",
            timestamp = "Wed Dec 10 2026 12:00:00 GMT+0000 (Coordinated Universal Time)",
        )
        assertTrue(message.contains("xml:lang='fa-IR'"))
        assertTrue(message.contains("name='fa-IR-FaridNeural'"))
        assertTrue(message.contains("الف &amp; &lt;ب&gt; &quot;ج&quot;"))
        assertFalse(message.contains("الف & <ب>"))
    }

    @Test
    fun allVoicesUseNaturalUnhurriedBaselineAndPreservePersianHalfSpaces() {
        val message = EdgeTtsProtocol.ssmlMessage("id", "fa-IR-DilaraNeural", "می‌روم؛ خانه‌ام", "now")
        assertTrue(message.contains("rate='+5%'"))
        assertTrue(message.contains("pitch='+6%'"))
        assertTrue(message.contains("می‌روم؛ خانه‌ام"))
        val other = EdgeTtsProtocol.ssmlMessage("id", "en-US-EmmaMultilingualNeural", "Hello", "now")
        assertTrue(other.contains("rate='+5%'"))
    }

    @Test
    fun ssmlWrapsEscapedTextInTheRequestedProsodyEnvelope() {
        val message = EdgeTtsProtocol.ssmlMessage(
            "id", "fa-IR-DilaraNeural", "سلام & <خوبی؟>\u0001", "now",
            prosody = Prosody(rate = "-6%", pitch = "+2Hz"),
        )
        val xml = message.substringAfter("\r\n\r\n")
        assertTrue(xml.contains("<prosody"))
        assertTrue(xml.contains("<speak"))
        assertTrue(xml.contains("rate='-6%'"))
        assertTrue(xml.contains("pitch='+2Hz'"))
        assertTrue(xml.contains("سلام &amp; &lt;خوبی؟&gt;"))
        val parsed = javax.xml.parsers.DocumentBuilderFactory.newInstance()
            .apply { isNamespaceAware = true }
            .newDocumentBuilder()
            .parse(org.xml.sax.InputSource(java.io.StringReader(xml)))
        assertEquals("speak", parsed.documentElement.localName)
    }

    @Test
    fun prosodyTokensBecomeSsmlBreaksAndDynamicRateAndPitchAreBounded() {
        val message = EdgeTtsProtocol.ssmlMessage("id", "fa-IR-DilaraNeural", "سلام [chuckle] خوب [breath] [pause]", "now", prosody = Prosody(rate = "-6%", pitch = "+2Hz"))
        assertTrue(message.contains("<break time=\"350ms\"/>"))
        assertFalse(message.contains("[chuckle]"))
        assertTrue(message.contains("rate='-6%'"))
        assertTrue(message.contains("pitch='+2Hz'"))
    }

    @Test
    fun persianQuestionsAndPausesReachEdgeUnchanged() {
        val message = EdgeTtsProtocol.ssmlMessage("id", "fa-IR-DilaraNeural", "خوبی؟ عالی! خب... بگو…", "now")
        assertTrue(message.contains("خوبی؟ عالی! خب... بگو…"))
        assertTrue(message.contains("rate='+5%'"))
        assertTrue(message.contains("pitch='+6%'"))
    }

    @Test
    fun binaryAudioParserHandlesTheLengthPrefixAndKeepsOnlyMp3Bytes() {
        val headers = "Path:audio\r\nContent-Type:audio/mpeg\r\n".toByteArray(StandardCharsets.UTF_8)
        val mp3 = byteArrayOf(0xff.toByte(), 0xfb.toByte(), 0x90.toByte(), 0x64)
        val frame = ByteBuffer.allocate(2 + headers.size + mp3.size)
            .putShort(headers.size.toShort())
            .put(headers)
            .put(mp3)
            .array()

        val parsed = EdgeTtsProtocol.parseBinaryMessage(frame)
        assertEquals("audio", parsed.path)
        assertEquals("audio/mpeg", parsed.contentType)
        assertArrayEquals(mp3, parsed.data)
    }

    @Test
    fun sentencesCommasAndNewlinesAreIndependentSpeechChunks() {
        assertEquals(
            listOf("First.", "Second?", "Third, fourth", "سلام!"),
            EdgeTtsText.split("First. Second? Third, fourth\nسلام!"),
        )
    }

    @Test
    fun longTextIsSplitIntoEscapedUtf8BoundedChunksWithoutBreakingCodePoints() {
        val text = ("سلام & 👋 ").repeat(300)
        val chunks = EdgeTtsText.split(text)
        assertTrue(chunks.size > 1)
        assertTrue(chunks.all { EdgeTtsText.escapedByteLength(it) <= EdgeTtsText.MAX_ESCAPED_TEXT_BYTES })
        assertEquals(text.trim().replace(Regex("\\s+"), " "), chunks.joinToString(" "))
    }
    @Test
    fun queueDrainsInOrderAndClosesOnlyAfterFinish() {
        val queue = EdgeTtsSpeechQueue(12)
        assertTrue(queue.offer("first"))
        assertTrue(queue.offer("second"))
        assertFalse(queue.offer("overflow"))
        assertTrue(queue.finish())
        assertFalse(queue.offer("late"))
        assertEquals("first", queue.take())
        assertEquals("second", queue.take())
        assertEquals(null, queue.take())
    }

    @Test
    fun cancellationDropsPendingTextAndWakesAWaitingWorker() {
        val queue = EdgeTtsSpeechQueue()
        val waiting = java.util.concurrent.CountDownLatch(1)
        val cancelled = java.util.concurrent.CountDownLatch(1)
        val worker = Thread {
            waiting.countDown()
            try { queue.take() } catch (_: java.util.concurrent.CancellationException) {
                cancelled.countDown()
            }
        }
        worker.start()
        assertTrue(waiting.await(1, java.util.concurrent.TimeUnit.SECONDS))
        queue.cancel()
        assertTrue(cancelled.await(1, java.util.concurrent.TimeUnit.SECONDS))
        worker.join(1000)
        assertFalse(queue.offer("late"))
    }

    @Test
    fun shortCommaClausesStayInOneSynthesisRequest() {
        assertEquals(listOf("مرسی، تو چه خبر؟"), EdgeTtsText.split("مرسی، تو چه خبر؟"))
        assertEquals(listOf("Thanks, how are you?"), EdgeTtsText.split("Thanks, how are you?"))
        assertEquals(listOf("این یک مثال است، بله."), EdgeTtsText.split("این یک مثال است، بله."))
        assertEquals(listOf("خب،"), EdgeTtsText.split("خب،"))
        assertEquals(listOf("می‌شود، درست است؟"), EdgeTtsText.split("می‌شود، درست است؟"))
    }

}
