package org.arvo.audiolab

import android.content.res.AssetManager
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineWhisperModelConfig
import java.security.MessageDigest

/** Adapter only. The native AAR and weights are NOT included until their exact notices/rights are reviewed. */
object WhisperBackend {
    private const val DIR = "whisper-tiny"
    private val expected = linkedMapOf(
        "tiny-encoder.int8.onnx" to "d24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434",
        "tiny-decoder.int8.onnx" to "d2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925",
        "tiny-tokens.txt" to "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126"
    )

    @JvmStatic fun decode(assets: AssetManager, pcm: ByteArray, language: Engines.Language): String {
        require(pcm.isNotEmpty() && pcm.size % 2 == 0 && pcm.size <= 960_000) {
            "Expected 1–30 seconds or less of PCM16 mono at 16 kHz"
        }
        // Verify complete assets before the native library can read any model bytes.
        for ((name, hash) in expected) {
            val digest = MessageDigest.getInstance("SHA-256")
            assets.open("$DIR/$name").use { input ->
                val buf = ByteArray(8192)
                while (true) { val n = input.read(buf); if (n < 0) break; digest.update(buf, 0, n) }
            }
            check(digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) } == hash) { "Model SHA-256 mismatch: $name" }
        }
        val lang = when (language) { Engines.Language.FA -> "fa"; Engines.Language.EN -> "en"; Engines.Language.AUTO -> "" }
        val config = OfflineRecognizerConfig(modelConfig = OfflineModelConfig(
            whisper = OfflineWhisperModelConfig(encoder = "$DIR/tiny-encoder.int8.onnx", decoder = "$DIR/tiny-decoder.int8.onnx", language = lang, task = "transcribe"),
            tokens = "$DIR/tiny-tokens.txt", modelType = "whisper", numThreads = 2, provider = "cpu"
        ))
        val samples = FloatArray(pcm.size / 2) { i ->
            val n = (pcm[i * 2].toInt() and 255) or (pcm[i * 2 + 1].toInt() shl 8)
            n.toShort().toFloat() / 32768.0f
        }
        val recognizer = OfflineRecognizer(assetManager = assets, config = config)
        try {
            val stream = recognizer.createStream()
            try { stream.acceptWaveform(samples, 16000); recognizer.decode(stream); return recognizer.getResult(stream).text }
            finally { stream.release() }
        } finally { recognizer.release() }
    }
}
