package com.k2fsa.sherpa.onnx
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class OfflineTtsVitsModelConfig(vararg args: Any?)
class OfflineTtsMatchaModelConfig
class OfflineTtsKokoroModelConfig
class OfflineTtsZipVoiceModelConfig
class OfflineTtsKittenModelConfig
class OfflineTtsPocketModelConfig
class OfflineTtsSupertonicModelConfig
class OfflineTtsModelConfig(vararg args: Any?)
class OfflineTtsConfig(vararg args: Any?)
object FakeSynthesis {
    @Volatile var entered = CountDownLatch(1)
    @Volatile var resume = CountDownLatch(1)
    fun reset() { entered = CountDownLatch(1); resume = CountDownLatch(1) }
}
class OfflineTts(assetManager: Any?, config: OfflineTtsConfig) {
    fun sampleRate() = 22050
    fun release() {}
    fun generateWithCallback(text: String, sid: Int, speed: Float, callback: (FloatArray) -> Int) {
        if (text.startsWith("old")) {
            FakeSynthesis.entered.countDown()
            check(FakeSynthesis.resume.await(10, TimeUnit.SECONDS)) { "timed out waiting to resume fake synthesis" }
        }
        callback(floatArrayOf(0.2f, 0.1f))
    }
}
