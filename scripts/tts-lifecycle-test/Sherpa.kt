package com.k2fsa.sherpa.onnx
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.Collections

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
    val instances = AtomicInteger()
    val releases = AtomicInteger()
    val failNextInit = AtomicBoolean(false)
    val generated = Collections.synchronizedList(mutableListOf<String>())
    @Volatile var entered = CountDownLatch(1)
    @Volatile var resume = CountDownLatch(1)
    fun reset() { entered = CountDownLatch(1); resume = CountDownLatch(1) }
}
class OfflineTts(assetManager: Any?, config: OfflineTtsConfig) {
    init {
        FakeSynthesis.instances.incrementAndGet()
        if (FakeSynthesis.failNextInit.compareAndSet(true, false)) throw OutOfMemoryError("simulated allocation failure")
    }
    fun sampleRate() = 22050
    fun release() { FakeSynthesis.releases.incrementAndGet() }
    fun generateWithCallback(text: String, sid: Int, speed: Float, callback: (FloatArray) -> Int) {
        FakeSynthesis.generated.add(text)
        if (text.startsWith("old")) {
            FakeSynthesis.entered.countDown()
            check(FakeSynthesis.resume.await(10, TimeUnit.SECONDS)) { "timed out waiting to resume fake synthesis" }
        }
        callback(floatArrayOf(0.2f, 0.1f))
    }
}
