package com.jarvis.phone

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Sec-MS-GEC v2 token generation. The CS64 checksum below is adapted from
 * `Migushthe2nd/MsEdgeTTS`'s SecMsGec module (MIT); see THIRD_PARTY_NOTICES.md.
 * The service token is time-windowed and is not an API key or user credential.
 */
internal object EdgeTtsAuth {
    const val TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
    private const val EDGE_COPYRIGHT = "Copyright (C) Microsoft Corporation. All rights reserved."
    private const val WINDOWS_EPOCH_SECONDS = 11_644_473_600L
    private const val TOKEN_WINDOW_SECONDS = 300L
    private const val TICKS_PER_SECOND = 10_000_000L

    private const val SWAP_FIRST_WORD = 0xEF0569FB.toInt()
    private const val SWAP_FIRST_SUM = 0x76F50F34
    private const val SWAP_FIRST_PRODUCT = 0xC3EFEA97.toInt()
    private const val SWAP_SECOND_WORD = 0xC31713DB.toInt()
    private const val SWAP_SECOND_SUM = 0x1881CE3C
    private const val SWAP_SECOND_PRODUCT = 0x35BD1EC9
    private val MIX_FIRST_WORD = intArrayOf(0xCF98B111.toInt(), 0x87085B9F.toInt(), 0x12CEB96D, 0x257E1D83)
    private val MIX_SECOND_WORD = intArrayOf(0xA27416F5.toInt(), 0xD38396FF.toInt(), 0x7C932B89, 0xBFA49F69.toInt())

    /** Generate the current five-minute token. */
    fun generate(unixSeconds: Long = System.currentTimeMillis() / 1_000L): String {
        val windowsSeconds = unixSeconds + WINDOWS_EPOCH_SECONDS
        val roundedSeconds = windowsSeconds - windowsSeconds % TOKEN_WINDOW_SECONDS
        val windowsTicks = roundedSeconds * TICKS_PER_SECOND
        val input = "$windowsTicks$TRUSTED_CLIENT_TOKEN"
        val message = (EDGE_COPYRIGHT + input).toByteArray(StandardCharsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(message)
        val checksum = cs64(message, digest)
        return "${toUpperHex(checksum)}-${toUpperHex(digest)}"
    }

    private fun cs64(message: ByteArray, digest: ByteArray): ByteArray {
        val firstKey = readUInt32LittleEndian(digest, 0) or 1
        val secondKey = readUInt32LittleEndian(digest, 4) or 1
        val padded = ByteArray(((message.size + 7) / 8) * 8)
        message.copyInto(padded)

        var swapSum = 0
        var lastSwap = 0
        var mix = 0
        var mixSum = 0
        var offset = 0
        while (offset < padded.size) {
            val firstWord = readUInt32LittleEndian(padded, offset)
            val secondWord = readUInt32LittleEndian(padded, offset + 4)
            val firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD, SWAP_FIRST_SUM, SWAP_FIRST_PRODUCT)
            lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD, SWAP_SECOND_SUM, SWAP_SECOND_PRODUCT)
            swapSum += firstSwap + lastSwap

            mix = swapAndMultiply(mix + firstWord, firstKey, MIX_FIRST_WORD)
            mixSum += mix
            mix = swapAndMultiply(mix + secondWord, secondKey, MIX_SECOND_WORD)
            mixSum += mix
            offset += 8
        }

        val checksum = ByteArray(8)
        writeUInt32LittleEndian(checksum, 0, lastSwap xor mix)
        writeUInt32LittleEndian(checksum, 4, swapSum xor mixSum)
        return checksum
    }

    private fun swapTerm(word: Int, key: Int, swappedWord: Int, swappedSum: Int, swappedProduct: Int): Int {
        val sum = word * key + swapHalves(word) * swappedWord
        val product = swapHalves(sum) * swappedSum
        return swapHalves(product) * swappedProduct + product
    }

    private fun swapAndMultiply(value: Int, key: Int, multipliers: IntArray): Int {
        var mixed = value * key
        for (multiplier in multipliers) mixed = swapHalves(mixed) * multiplier
        return mixed
    }

    private fun swapHalves(value: Int): Int = (value shl 16) or (value ushr 16)

    private fun readUInt32LittleEndian(bytes: ByteArray, offset: Int): Int =
        (bytes[offset].toInt() and 0xff) or
            ((bytes[offset + 1].toInt() and 0xff) shl 8) or
            ((bytes[offset + 2].toInt() and 0xff) shl 16) or
            ((bytes[offset + 3].toInt() and 0xff) shl 24)

    private fun writeUInt32LittleEndian(bytes: ByteArray, offset: Int, value: Int) {
        bytes[offset] = value.toByte()
        bytes[offset + 1] = (value ushr 8).toByte()
        bytes[offset + 2] = (value ushr 16).toByte()
        bytes[offset + 3] = (value ushr 24).toByte()
    }

    private fun toUpperHex(bytes: ByteArray): String = buildString(bytes.size * 2) {
        val hex = "0123456789ABCDEF"
        bytes.forEach { byte ->
            val value = byte.toInt() and 0xff
            append(hex[value ushr 4])
            append(hex[value and 0x0f])
        }
    }
}
