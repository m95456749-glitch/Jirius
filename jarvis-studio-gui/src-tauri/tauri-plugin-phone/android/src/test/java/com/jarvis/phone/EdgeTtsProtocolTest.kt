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
            text = "الف & <ب> \"ج\" 'د'",
            timestamp = "Wed Dec 10 2026 12:00:00 GMT+0000 (Coordinated Universal Time)",
        )
        assertTrue(message.contains("xml:lang='fa-IR'"))
        assertTrue(message.contains("name='fa-IR-FaridNeural'"))
        assertTrue(message.contains("الف &amp; &lt;ب&gt; &quot;ج&quot; &apos;د&apos;"))
        assertFalse(message.contains("الف & <ب>"))
        val payload = message.substringAfter("\r\n\r\n")
        val document = javax.xml.parsers.DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
            .newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(payload)))
        assertEquals("fa-IR", document.documentElement.getAttribute("xml:lang"))
        assertEquals(1, document.getElementsByTagNameNS("http://www.w3.org/2001/10/synthesis", "voice").length)
        assertEquals(1, document.getElementsByTagNameNS("http://www.w3.org/2001/10/synthesis", "prosody").length)
    }

    @Test
    fun dilaraUsesTheCalibratedBaselineAndOtherVoicesKeepTheirExistingFallback() {
        val message = EdgeTtsProtocol.ssmlMessage("id", "fa-IR-DilaraNeural", "می‌روم؛ خانه‌ام", "now")
        assertTrue(message.contains("rate='-6%'"))
        assertTrue(message.contains("pitch='+2Hz'"))
        assertTrue(message.contains("volume='-15%'"))
        assertTrue(message.contains("می‌روم؛ خانه‌ام"))
        assertFalse(message.contains("<break"))
        assertTrue(message.contains("<speak"))
        assertTrue(message.contains("</speak>"))
        val emma = EdgeTtsProtocol.ssmlMessage("id", "en-US-EmmaMultilingualNeural", "Hello there", "now")
        assertTrue(emma.contains("rate='-6%'"))
        assertTrue(emma.contains("pitch='+1Hz'"))
        assertTrue(emma.contains("volume='-22%'"))
        val other = EdgeTtsProtocol.ssmlMessage("id", "en-US-AriaNeural", "Hello", "now")
        assertTrue(other.contains("rate='-7%'"))
    }

    @Test
    fun mixedTextRoutesToSequentialTurnsAndEverySsmlTurnHasExactlyOneVoiceAndProsody() {
        val routed = EdgeTtsText.routeByVoice(
            "«Actions speak louder than words.» یعنی: صدای عمل، رساتر از کلام است",
            "fa-IR-DilaraNeural",
        )
        assertEquals(2, routed.size)
        assertEquals("en-US-EmmaMultilingualNeural", routed[0].voice)
        assertEquals("Actions speak louder than words.", routed[0].text.trim('«', '»'))
        assertEquals("fa-IR-DilaraNeural", routed[1].voice)
        assertTrue(routed[1].text.contains("یعنی:"))

        val technical = EdgeTtsText.routeByVoice("بلوتوث و وای‌فای", "fa-IR-DilaraNeural")
        assertEquals(1, technical.size)
        assertEquals("fa-IR-DilaraNeural", technical.single().voice)
        val phrase = EdgeTtsText.routeByVoice("Actions speak louder than words.", "fa-IR-DilaraNeural")
        assertEquals("en-US-EmmaMultilingualNeural", phrase.single().voice)
        val unknownLoanword = EdgeTtsText.routeByVoice("امروز xyz بودم", "fa-IR-DilaraNeural")
        assertEquals(3, unknownLoanword.size)
        assertEquals("en-US-EmmaMultilingualNeural", unknownLoanword[1].voice)
        assertEquals("xyz", unknownLoanword[1].text)

        for ((index, turn) in routed.withIndex()) {
            val message = EdgeTtsProtocol.ssmlMessage("id-$index", turn.voice, turn.text, "now")
            val payload = message.substringAfter("\r\n\r\n")
            val speak = javax.xml.parsers.DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
                .newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(payload)))
            val voices = speak.getElementsByTagNameNS("http://www.w3.org/2001/10/synthesis", "voice")
            val prosodies = speak.getElementsByTagNameNS("http://www.w3.org/2001/10/synthesis", "prosody")
            assertEquals(1, voices.length)
            assertEquals(1, prosodies.length)
            assertEquals("speak", voices.item(0).parentNode.localName)
            assertEquals("prosody", voices.item(0).firstChild.localName)
            assertFalse(message.contains("<break"))
            val expectedLanguage = if (turn.voice == "en-US-EmmaMultilingualNeural") "en-US" else "fa-IR"
            assertEquals(expectedLanguage, speak.documentElement.getAttribute("xml:lang"))
            val attributes = prosodies.item(0).attributes
            assertEquals("-6%", attributes.getNamedItem("rate").nodeValue)
            if (turn.voice == "en-US-EmmaMultilingualNeural") {
                assertEquals("+1Hz", attributes.getNamedItem("pitch").nodeValue)
                assertEquals("-22%", attributes.getNamedItem("volume").nodeValue)
            } else {
                assertEquals("+2Hz", attributes.getNamedItem("pitch").nodeValue)
                assertEquals("-15%", attributes.getNamedItem("volume").nodeValue)
            }
        }
    }

    @Test
    fun punctuationOnlyAndWhitespaceSegmentsNeverBecomeSynthesisTurns() {
        assertTrue(EdgeTtsText.routeByVoice("", "fa-IR-DilaraNeural").isEmpty())
        assertTrue(EdgeTtsText.routeByVoice("  \t\n  ", "fa-IR-DilaraNeural").isEmpty())
        assertTrue(EdgeTtsText.routeByVoice("... , !?", "fa-IR-DilaraNeural").isEmpty())
        val routed = EdgeTtsText.routeByVoice("... Hello!!! ...", "fa-IR-DilaraNeural")
        assertEquals(1, routed.size)
        assertEquals("... Hello!!! ...", routed.single().text)
        assertTrue(routed.single().text.any(Char::isLetterOrDigit))
    }

    @Test
    fun persianQuestionsAndPausesReachEdgeUnchanged() {
        val message = EdgeTtsProtocol.ssmlMessage("id", "fa-IR-DilaraNeural", "خوبی؟ عالی! خب... بگو…", "now")
        assertTrue(message.contains("خوبی؟ عالی! خب... بگو…"))
        assertTrue(message.contains("rate='-6%'"))
        assertTrue(message.contains("pitch='+2Hz'"))
        assertTrue(message.contains("volume='-15%'"))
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
    fun shortMixedSentencesStayInOneSynthesisTurn() {
        assertEquals(emptyList<String>(), EdgeTtsText.split("   \t\n  "))
        assertEquals(
            listOf("First. Second? Third, fourth سلام!"),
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
