package com.jarvis.phone

import android.util.Base64
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

internal data class EdgeTtsBinaryMessage(
    val path: String?,
    val contentType: String?,
    val data: ByteArray,
)

/** Pure message formatting/parsing, kept separate so protocol boundaries can be unit-tested. */
internal object EdgeTtsProtocol {
    private const val AUDIO_FORMAT = "audio-24khz-48kbitrate-mono-mp3"

    fun speechConfigMessage(timestamp: String): String =
        "X-Timestamp:$timestamp\r\n" +
            "Content-Type:application/json; charset=utf-8\r\n" +
            "Path:speech.config\r\n\r\n" +
            "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{" +
            "\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}," +
            "\"outputFormat\":\"$AUDIO_FORMAT\"}}}}\r\n"

    fun ssmlMessage(
        requestId: String,
        voice: String,
        text: String,
        timestamp: String,
        prosody: Prosody? = null,
    ): String {
        val parts = voice.split('-')
        val locale = if (parts.size >= 2) "${parts[0]}-${parts[1]}" else "en-US"
        val acousticLock = voice == ProsodyProfile.PERSIAN_VOICE || voice == "en-US-EmmaMultilingualNeural"
        val chosen = if (acousticLock) {
            // Both voices use the calibrated baseline. Keep this exact lock across
            // every sibling segment in a mixed-script request.
            ProsodyProfile.ssmlAttributes(Prosody.NEUTRAL)
        } else {
            ProsodyProfile.ssmlAttributes(prosody ?: Prosody(rate = "-7%", pitch = "+1Hz"))
        }
        val body = if (voice == ProsodyProfile.PERSIAN_VOICE) mixedScriptBody(text, chosen)
            else voiceBlock(voice, EdgeTtsText.escapeXml(text), chosen)
        val ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' " +
            "xml:lang='$locale'>$body</speak>"
        return "X-RequestId:$requestId\r\n" +
            "Content-Type:application/ssml+xml\r\n" +
            "X-Timestamp:${timestamp}Z\r\n" +
            "Path:ssml\r\n\r\n$ssml"
    }

    private fun voiceBlock(voice: String, escapedText: String, prosody: Prosody): String {
        val attributes = "rate='${prosody.rate}' pitch='${prosody.pitch}' volume='${prosody.volume}'"
        val language = if (voice == "en-US-EmmaMultilingualNeural") " xml:lang='en-US'" else ""
        return "<voice name='$voice'$language><prosody $attributes>$escapedText</prosody></voice>"
    }

    /** Compose alternating sibling voice blocks directly below <speak>; never nest voice/prosody. */
    private fun mixedScriptBody(text: String, prosody: Prosody): String {
        val latinWord = "[A-Za-z][A-Za-z0-9]*(?:[’'-][A-Za-z0-9]+)*"
        // Include adjacent sentence-ending punctuation in Emma's text when it follows
        // the final Latin word, while preserving all inter-segment whitespace verbatim.
        val englishPhrase = Regex("(?<![A-Za-z])$latinWord(?:\\s+$latinWord)*(?:[.!?]+)?(?![A-Za-z])")
        val out = StringBuilder(text.length + 256)
        var cursor = 0
        for (match in englishPhrase.findAll(text)) {
            if (match.range.first > cursor) {
                val persian = EdgeTtsText.escapeXml(text.substring(cursor, match.range.first))
                if (persian.isNotEmpty()) out.append(voiceBlock(ProsodyProfile.PERSIAN_VOICE, persian, prosody))
            }
            val english = EdgeTtsText.escapeXml(match.value)
            if (english.isNotEmpty()) out.append(voiceBlock("en-US-EmmaMultilingualNeural", english, prosody))
            cursor = match.range.last + 1
        }
        if (cursor < text.length) {
            val persian = EdgeTtsText.escapeXml(text.substring(cursor))
            if (persian.isNotEmpty()) out.append(voiceBlock(ProsodyProfile.PERSIAN_VOICE, persian, prosody))
        }
        return out.toString()
    }

    fun parseTextMessage(payload: ByteArray): Pair<Map<String, String>, String> {
        val text = String(payload, StandardCharsets.UTF_8)
        val separator = text.indexOf("\r\n\r\n")
        if (separator < 0) throw IOException("Edge TTS returned a malformed text frame.")
        val headers = parseHeaders(text.substring(0, separator))
        return headers to text.substring(separator + 4)
    }

    fun parseBinaryMessage(payload: ByteArray): EdgeTtsBinaryMessage {
        if (payload.size < 2) throw IOException("Edge TTS returned a short binary frame.")
        val headerLength = ((payload[0].toInt() and 0xff) shl 8) or (payload[1].toInt() and 0xff)
        val headerStart = 2
        val headerEnd = headerStart + headerLength
        if (headerEnd > payload.size) throw IOException("Edge TTS returned an invalid binary header length.")

        val headers = parseHeaders(String(payload, headerStart, headerLength, StandardCharsets.UTF_8))
        var dataStart = headerEnd
        // The wire length can end just before the CRLF separator, include one CRLF, or
        // include the entire separator; accept those equivalent encodings defensively.
        if (hasBytes(payload, dataStart, 13, 10, 13, 10)) dataStart += 4
        else if (hasBytes(payload, dataStart, 13, 10)) dataStart += 2
        return EdgeTtsBinaryMessage(
            path = headers["path"],
            contentType = headers["content-type"],
            data = payload.copyOfRange(dataStart, payload.size),
        )
    }

    internal fun parseHeaders(block: String): Map<String, String> = buildMap {
        block.split("\r\n").forEach { line ->
            val separator = line.indexOf(':')
            if (separator <= 0) return@forEach
            val name = line.substring(0, separator).trim().lowercase(Locale.ROOT)
            val value = line.substring(separator + 1).trim()
            if (name.isNotEmpty()) put(name, value)
        }
    }

    private fun hasBytes(bytes: ByteArray, offset: Int, vararg expected: Int): Boolean {
        if (offset < 0 || offset + expected.size > bytes.size) return false
        return expected.indices.all { (bytes[offset + it].toInt() and 0xff) == expected[it] }
    }
}

/**
 * Direct Android WebSocket client for Edge Read Aloud. It uses TLS with Android's
 * normal certificate validation, keeps text out of URLs/logs, and can be closed from
 * STOP or consent revocation while a read is blocked.
 */
internal class EdgeTtsWebSocket {
    companion object {
        private const val HOST = "speech.platform.bing.com"
        private const val PORT = 443
        private const val RESOURCE = "/consumer/speech/synthesize/readaloud/edge/v1"
        private const val SEC_WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val EXTENSION_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"
        private const val EDGE_VERSION = "143.0.3650.75"
        private const val SEC_MS_GEC_VERSION = "2-$EDGE_VERSION"
        private const val USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val HANDSHAKE_TIMEOUT_MS = 15_000
        private const val RECEIVE_TIMEOUT_MS = 90_000
        private const val MAX_HTTP_HEADER_BYTES = 16 * 1024
        private const val MAX_FRAME_BYTES = 1024 * 1024
        private const val MAX_MESSAGE_BYTES = 1024 * 1024
        private const val MAX_AUDIO_BYTES = 1024 * 1024

        internal data class Message(val opcode: Int, val final: Boolean, val payload: ByteArray)

        /** A pre-warmed session is only useful while the user is still near the end of their
         *  sentence; anything older is closed rather than handed to a later reply. The voice
         *  is per SSML request, so one connection serves any allowed voice. */
        private const val WARM_TTL_MS = 20_000
        private val warmLock = Any()
        private var warmSession: EdgeTtsWebSocket? = null
        private var warmAt = 0L

        /** Open TLS and the WebSocket handshake ahead of the first sentence (no text sent). */
        fun prewarm(voice: String, isCurrent: () -> Boolean) {
            val now = System.currentTimeMillis()
            synchronized(warmLock) {
                val existing = warmSession
                if (existing != null && !existing.cancelled && now - warmAt <= WARM_TTL_MS) return
                warmSession = null
                if (existing != null) existing.cancel()
            }
            val candidate = EdgeTtsWebSocket()
            try {
                candidate.warmUp(voice, isCurrent)
            } catch (_: Throwable) {
                candidate.cancel()
                return
            }
            if (!isCurrent()) {
                candidate.cancel()
                return
            }
            val previous = synchronized(warmLock) {
                val existing = warmSession
                warmSession = candidate
                warmAt = System.currentTimeMillis()
                existing
            }
            if (previous != null && previous !== candidate) previous.cancel()
        }

        /** Hand an unexpired pre-warmed session to the worker about to synthesize; else null. */
        fun takeWarmSession(): EdgeTtsWebSocket? {
            val (session, at) = synchronized(warmLock) {
                val current = warmSession
                warmSession = null
                current to warmAt
            }
            if (session == null) return null
            if (session.cancelled || System.currentTimeMillis() - at > WARM_TTL_MS) {
                session.cancel()
                return null
            }
            return session
        }

        /** STOP, consent change, shutdown: nothing pre-warmed may stay connected. */
        fun closeWarmSession() {
            val session = synchronized(warmLock) {
                val current = warmSession
                warmSession = null
                current
            }
            session?.cancel()
        }
    }

    private data class Connection(
        val socket: SSLSocket,
        val input: BufferedInputStream,
        val output: BufferedOutputStream,
    )

    private class HandshakeException(
        val status: Int,
        val serverDateMillis: Long?,
    ) : IOException("Edge TTS WebSocket handshake returned HTTP $status.")

    private val lock = Any()
    /** Serializes connect/turn work on the pooled session; cancel() never takes it. */
    private val session = Any()
    private val random = SecureRandom()
    @Volatile private var cancelled = false
    @Volatile private var activeSocket: Socket? = null
    private var sessionConnection: Connection? = null
    private var sessionConfigSent = false

    /** Open TLS and the WebSocket handshake ahead of the first sentence. Sends no reply text. */
    fun warmUp(voice: String, isCurrent: () -> Boolean) {
        requireAllowedVoice(voice)
        synchronized(session) {
            if (cancelled || sessionConnection != null) return
            ensureActive(isCurrent)
            ensureSessionLocked(isCurrent)
        }
    }

    /** One bounded text segment; the returned value is MP3, not PCM. The session is reused
     *  across calls so later sentences do not pay another TCP/TLS/WebSocket handshake. */
    fun synthesize(
        text: String,
        voice: String,
        isCurrent: () -> Boolean,
        prosody: Prosody? = null,
    ): ByteArray {
        require(text.isNotBlank()) { "Edge TTS text is empty." }
        val allowedVoice = requireAllowedVoice(voice)
        synchronized(session) {
            ensureActive(isCurrent)
            for (attempt in 0..1) {
                // A pooled socket can be closed by the service between sentences: reconnect once.
                val reused = sessionConnection != null
                try {
                    ensureSessionLocked(isCurrent)
                    return synthesizeTurn(text, allowedVoice, isCurrent, prosody)
                } catch (error: InterruptedException) {
                    closePooledSocketLocked()
                    throw error
                } catch (error: IOException) {
                    closePooledSocketLocked()
                    if (attempt == 0 && reused) continue
                    throw error
                }
            }
            throw IOException("Edge TTS could not open a secure connection.")
        }
    }

    /** Immediately close a blocked connection. The instance is single-use after cancel(). */
    fun cancel() {
        cancelled = true
        closeActiveSocket()
    }

    /** Close the pooled session after the final sentence; the instance is not reused. */
    fun close() {
        synchronized(session) { closePooledSocketLocked() }
    }

    private fun requireAllowedVoice(voice: String): String = when (voice) {
        "fa-IR-DilaraNeural", "fa-IR-FaridNeural", "en-US-EmmaMultilingualNeural" -> voice
        else -> throw IllegalArgumentException("Unsupported Edge TTS voice.")
    }

    private fun ensureSessionLocked(isCurrent: () -> Boolean) {
        if (sessionConnection != null) return
        ensureActive(isCurrent)
        var clockOffsetMillis = 0L
        for (attempt in 0..1) {
            val connectionId = compactUuid()
            val token = EdgeTtsAuth.generate((System.currentTimeMillis() + clockOffsetMillis) / 1_000L)
            try {
                sessionConnection = openConnection(token, connectionId, isCurrent)
                sessionConfigSent = false
                return
            } catch (error: HandshakeException) {
                closeActiveSocket()
                if (attempt == 0 && error.status == 403 && error.serverDateMillis != null) {
                    clockOffsetMillis = error.serverDateMillis - System.currentTimeMillis()
                    continue
                }
                throw IOException(
                    "Edge TTS handshake failed (HTTP ${error.status}). The online service may be unavailable, rate-limited, or have changed.",
                    error,
                )
            } catch (error: Throwable) {
                closePooledSocketLocked()
                throw error
            }
        }
        throw IOException("Edge TTS could not open a secure connection.")
    }

    private fun synthesizeTurn(
        text: String,
        voice: String,
        isCurrent: () -> Boolean,
        prosody: Prosody? = null,
    ): ByteArray {
        val connection = sessionConnection
            ?: throw IOException("Edge TTS has no open connection.")
        if (!sessionConfigSent) {
            sendText(connection, EdgeTtsProtocol.speechConfigMessage(edgeTimestamp()))
            sessionConfigSent = true
        }
        val requestId = compactUuid()
        sendText(connection, EdgeTtsProtocol.ssmlMessage(requestId, voice, text, edgeTimestamp(), prosody))

        val audio = ByteArrayOutputStream()
        var turnEnded = false
        while (!turnEnded) {
            ensureActive(isCurrent)
            val message = readMessage(connection, isCurrent)
            when (message.opcode) {
                1 -> {
                    val (headers, _) = EdgeTtsProtocol.parseTextMessage(message.payload)
                    when (headers["path"]) {
                        "turn.end" -> turnEnded = true
                        "audio.metadata", "response", "turn.start" -> Unit
                        null -> throw IOException("Edge TTS returned a text frame without a Path header.")
                        else -> throw IOException("Edge TTS returned an unexpected message type.")
                    }
                }
                2 -> {
                    val binary = EdgeTtsProtocol.parseBinaryMessage(message.payload)
                    if (binary.path != "audio") throw IOException("Edge TTS returned a non-audio binary frame.")
                    if (binary.contentType == null) {
                        if (binary.data.isNotEmpty()) throw IOException("Edge TTS returned untyped audio data.")
                    } else {
                        if (binary.contentType != "audio/mpeg")
                            throw IOException("Edge TTS returned an unsupported audio format.")
                        if (binary.data.isEmpty()) throw IOException("Edge TTS returned an empty audio frame.")
                        if (audio.size() + binary.data.size > MAX_AUDIO_BYTES)
                            throw IOException("Edge TTS response exceeded the bounded audio limit.")
                        audio.write(binary.data)
                    }
                }
                else -> throw IOException("Edge TTS returned an unexpected WebSocket message.")
            }
        }
        ensureActive(isCurrent)
        if (audio.size() == 0) throw IOException("Edge TTS completed without audio.")
        return audio.toByteArray()
    }

    private fun closePooledSocketLocked() {
        val connection = sessionConnection
        sessionConnection = null
        sessionConfigSent = false
        if (connection != null) closeConnection(connection) else closeActiveSocket()
    }

    private fun openConnection(token: String, connectionId: String, isCurrent: () -> Boolean): Connection {
        val tcp = Socket()
        registerSocket(tcp)
        tcp.tcpNoDelay = true
        tcp.connect(InetSocketAddress(HOST, PORT), CONNECT_TIMEOUT_MS)
        ensureActive(isCurrent)

        val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
        val tls = factory.createSocket(tcp, HOST, PORT, true) as SSLSocket
        adoptTlsSocket(tcp, tls)
        tls.soTimeout = HANDSHAKE_TIMEOUT_MS
        val protocols = tls.supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }
        if (protocols.isNotEmpty()) tls.enabledProtocols = protocols.toTypedArray()
        tls.startHandshake()
        ensureActive(isCurrent)

        val input = BufferedInputStream(tls.inputStream)
        val output = BufferedOutputStream(tls.outputStream)
        val keyBytes = ByteArray(16).also(random::nextBytes)
        val websocketKey = Base64.encodeToString(keyBytes, Base64.NO_WRAP)
        val path = "$RESOURCE?TrustedClientToken=${EdgeTtsAuth.TRUSTED_CLIENT_TOKEN}" +
            "&Sec-MS-GEC=$token&Sec-MS-GEC-Version=$SEC_MS_GEC_VERSION&ConnectionId=$connectionId"
        val request = "GET $path HTTP/1.1\r\n" +
            "Host: $HOST\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Version: 13\r\n" +
            "Sec-WebSocket-Key: $websocketKey\r\n" +
            "Origin: $EXTENSION_ORIGIN\r\n" +
            "User-Agent: $USER_AGENT\r\n" +
            "Cache-Control: no-cache\r\n" +
            "Pragma: no-cache\r\n" +
            "Cookie: muid=${compactUuid()};\r\n\r\n"
        output.write(request.toByteArray(StandardCharsets.US_ASCII))
        output.flush()

        val response = readHttpHeaders(input)
        val lines = response.split("\r\n")
        val status = lines.firstOrNull()?.trim()?.split(Regex("\\s+"))?.getOrNull(1)?.toIntOrNull()
            ?: throw IOException("Edge TTS returned an invalid WebSocket response.")
        val headers = EdgeTtsProtocol.parseHeaders(lines.drop(1).joinToString("\r\n"))
        if (status != 101) throw HandshakeException(status, parseHttpDate(headers["date"]))
        val accept = headers["sec-websocket-accept"]
            ?: throw IOException("Edge TTS omitted the WebSocket accept header.")
        val expected = Base64.encodeToString(
            MessageDigest.getInstance("SHA-1")
                .digest((websocketKey + SEC_WEBSOCKET_GUID).toByteArray(StandardCharsets.US_ASCII)),
            Base64.NO_WRAP,
        )
        if (accept != expected) throw IOException("Edge TTS returned an invalid WebSocket accept header.")
        tls.soTimeout = RECEIVE_TIMEOUT_MS
        return Connection(tls, input, output)
    }

    private fun readHttpHeaders(input: BufferedInputStream): String {
        val bytes = ByteArrayOutputStream()
        var matched = 0
        val terminator = intArrayOf(13, 10, 13, 10)
        while (bytes.size() < MAX_HTTP_HEADER_BYTES) {
            val next = input.read()
            if (next < 0) throw EOFException("Edge TTS closed during the WebSocket handshake.")
            bytes.write(next)
            matched = when {
                next == terminator[matched] -> matched + 1
                next == 13 -> 1
                else -> 0
            }
            if (matched == terminator.size) return String(bytes.toByteArray(), StandardCharsets.US_ASCII)
        }
        throw IOException("Edge TTS WebSocket headers exceeded the safety limit.")
    }

    private fun sendText(connection: Connection, text: String) =
        sendFrame(connection.output, 1, text.toByteArray(StandardCharsets.UTF_8))

    private fun sendFrame(output: BufferedOutputStream, opcode: Int, payload: ByteArray) {
        if (payload.size > MAX_MESSAGE_BYTES) throw IOException("Edge TTS request exceeded the message limit.")
        val mask = ByteArray(4).also(random::nextBytes)
        val header = ByteArrayOutputStream()
        header.write(0x80 or (opcode and 0x0f))
        when {
            payload.size < 126 -> header.write(0x80 or payload.size)
            payload.size <= 0xffff -> {
                header.write(0x80 or 126)
                header.write((payload.size ushr 8) and 0xff)
                header.write(payload.size and 0xff)
            }
            else -> {
                header.write(0x80 or 127)
                val size = payload.size.toLong()
                for (shift in 56 downTo 0 step 8) header.write(((size ushr shift) and 0xff).toInt())
            }
        }
        header.write(mask)
        val masked = ByteArray(payload.size)
        for (index in payload.indices) masked[index] = (payload[index].toInt() xor mask[index and 3].toInt()).toByte()
        output.write(header.toByteArray())
        output.write(masked)
        output.flush()
    }

    private fun readMessage(connection: Connection, isCurrent: () -> Boolean): Message {
        var messageOpcode = 0
        val payload = ByteArrayOutputStream()
        while (true) {
            ensureActive(isCurrent)
            val frame = readFrame(connection.input)
            when (frame.opcode) {
                8 -> {
                    try { sendFrame(connection.output, 8, frame.payload) } catch (_: Throwable) { }
                    throw EOFException("Edge TTS closed before the synthesis turn ended.")
                }
                9 -> sendFrame(connection.output, 10, frame.payload)
                10 -> Unit
                1, 2 -> {
                    if (messageOpcode != 0) throw IOException("Edge TTS sent nested fragmented messages.")
                    messageOpcode = frame.opcode
                    appendFragment(payload, frame.payload)
                    if (frame.final) return Message(messageOpcode, true, payload.toByteArray())
                }
                0 -> {
                    if (messageOpcode == 0) throw IOException("Edge TTS sent an unexpected continuation frame.")
                    appendFragment(payload, frame.payload)
                    if (frame.final) return Message(messageOpcode, true, payload.toByteArray())
                }
                else -> throw IOException("Edge TTS sent an unsupported WebSocket frame.")
            }
        }
    }

    private fun readFrame(input: BufferedInputStream): Message {
        val first = readUnsignedByte(input)
        val second = readUnsignedByte(input)
        if (first and 0x70 != 0) throw IOException("Edge TTS used an unsupported WebSocket extension.")
        val final = first and 0x80 != 0
        val opcode = first and 0x0f
        val masked = second and 0x80 != 0
        val lengthCode = second and 0x7f
        val length = when (lengthCode) {
            in 0..125 -> lengthCode.toLong()
            126 -> ((readUnsignedByte(input) shl 8) or readUnsignedByte(input)).toLong()
            else -> {
                var value = 0L
                repeat(8) { index ->
                    val next = readUnsignedByte(input)
                    if (index == 0 && next and 0x80 != 0) throw IOException("Edge TTS sent an invalid frame length.")
                    value = (value shl 8) or next.toLong()
                }
                value
            }
        }
        if (length < 0 || length > MAX_FRAME_BYTES) throw IOException("Edge TTS frame exceeded the safety limit.")
        val control = opcode >= 8
        if (control && (!final || length > 125)) throw IOException("Edge TTS sent an invalid control frame.")
        val mask = if (masked) readExactly(input, 4) else null
        val payload = readExactly(input, length.toInt())
        if (mask != null) for (index in payload.indices) payload[index] = (payload[index].toInt() xor mask[index and 3].toInt()).toByte()
        return Message(opcode, final, payload)
    }

    private fun appendFragment(target: ByteArrayOutputStream, fragment: ByteArray) {
        if (target.size() + fragment.size > MAX_MESSAGE_BYTES)
            throw IOException("Edge TTS WebSocket message exceeded the safety limit.")
        target.write(fragment)
    }

    private fun readUnsignedByte(input: BufferedInputStream): Int = input.read().also {
        if (it < 0) throw EOFException("Edge TTS WebSocket connection closed unexpectedly.")
    }

    private fun readExactly(input: BufferedInputStream, size: Int): ByteArray {
        val data = ByteArray(size)
        var offset = 0
        while (offset < size) {
            val count = input.read(data, offset, size - offset)
            if (count < 0) throw EOFException("Edge TTS WebSocket frame ended unexpectedly.")
            if (count == 0) continue
            offset += count
        }
        return data
    }

    private fun ensureActive(isCurrent: () -> Boolean) {
        if (cancelled || Thread.currentThread().isInterrupted || !isCurrent())
            throw InterruptedException("Edge TTS was stopped.")
    }

    private fun registerSocket(socket: Socket) {
        synchronized(lock) {
            if (cancelled) {
                try { socket.close() } catch (_: Throwable) { }
                throw InterruptedException("Edge TTS was stopped.")
            }
            activeSocket = socket
        }
    }

    private fun adoptTlsSocket(previous: Socket, tls: SSLSocket) {
        synchronized(lock) {
            if (cancelled) {
                try { tls.close() } catch (_: Throwable) { }
                throw InterruptedException("Edge TTS was stopped.")
            }
            if (activeSocket !== previous) {
                try { tls.close() } catch (_: Throwable) { }
                throw InterruptedException("Edge TTS connection was replaced.")
            }
            activeSocket = tls
        }
    }

    private fun closeConnection(connection: Connection) {
        synchronized(lock) {
            if (activeSocket === connection.socket) activeSocket = null
        }
        try { connection.socket.close() } catch (_: Throwable) { }
    }

    private fun closeActiveSocket() {
        val socket = synchronized(lock) { activeSocket.also { activeSocket = null } }
        try { socket?.close() } catch (_: Throwable) { }
    }

    private fun compactUuid(): String = UUID.randomUUID().toString().replace("-", "").lowercase(Locale.ROOT)

    private fun edgeTimestamp(): String = SimpleDateFormat(
        "EEE MMM dd yyyy HH:mm:ss 'GMT+0000 (Coordinated Universal Time)'",
        Locale.US,
    ).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())

    private fun parseHttpDate(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        return try {
            SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US)
                .apply { timeZone = TimeZone.getTimeZone("GMT"); isLenient = false }
                .parse(value)?.time
        } catch (_: Exception) {
            null
        }
    }
}
