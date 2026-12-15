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
    fun longTextIsSplitIntoEscapedUtf8BoundedChunksWithoutBreakingCodePoints() {
        val text = ("سلام & 👋 ").repeat(300)
        val chunks = EdgeTtsText.split(text)
        assertTrue(chunks.size > 1)
        assertTrue(chunks.all { EdgeTtsText.escapedByteLength(it) <= EdgeTtsText.MAX_ESCAPED_TEXT_BYTES })
        assertEquals(text.trim().replace(Regex("\\s+"), " "), chunks.joinToString(" "))
    }
}
