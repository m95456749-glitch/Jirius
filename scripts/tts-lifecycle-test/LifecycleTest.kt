package com.jarvis.phone
import android.content.Context
import android.media.AudioTrack
import com.k2fsa.sherpa.onnx.FakeSynthesis
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

private fun waitFor(latch: CountDownLatch, message: String) {
    check(latch.await(10, TimeUnit.SECONDS)) { message }
}
private data class Result(val finished: Boolean, val error: String?)
fun main() {
    val voice = EmbeddedTts(Context())
    try {
        FakeSynthesis.reset()
        val stoppedDone = CountDownLatch(1)
        val stopped = AtomicReference<Result>()
        val writesBeforeStop = AudioTrack.writes.get()
        voice.speak("old stop") { finished, error -> stopped.set(Result(finished, error)); stoppedDone.countDown() }
        waitFor(FakeSynthesis.entered, "old speech did not start")
        val pausesBefore = AudioTrack.pauses.get()
        val flushesBefore = AudioTrack.flushes.get()
        voice.stop()
        check(AudioTrack.pauses.get() > pausesBefore && AudioTrack.flushes.get() > flushesBefore) { "stop did not pause and flush" }
        FakeSynthesis.resume.countDown()
        waitFor(stoppedDone, "stopped speech did not finish")
        check(stopped.get() == Result(false, null)) { "stop result was ${stopped.get()}" }
        check(AudioTrack.writes.get() == writesBeforeStop) { "stopped speech wrote audio after cancellation" }
        println("PASS: stop pauses and flushes, cancels the old callback and prevents its audio write")

        FakeSynthesis.reset()
        val oldDone = CountDownLatch(1)
        val newDone = CountDownLatch(1)
        val oldResult = AtomicReference<Result>()
        val newResult = AtomicReference<Result>()
        val writesBeforeReplace = AudioTrack.writes.get()
        voice.speak("old replacement") { finished, error -> oldResult.set(Result(finished, error)); oldDone.countDown() }
        waitFor(FakeSynthesis.entered, "old speech did not start before replacement")
        voice.speak("new reply") { finished, error -> newResult.set(Result(finished, error)); newDone.countDown() }
        FakeSynthesis.resume.countDown()
        waitFor(oldDone, "old replacement speech did not finish")
        waitFor(newDone, "new speech did not finish")
        check(oldResult.get() == Result(false, null)) { "old result was ${oldResult.get()}" }
        check(newResult.get() == Result(true, null)) { "new result was ${newResult.get()}" }
        check(AudioTrack.writes.get() - writesBeforeReplace == 2) { "expected only new samples and its silence tail" }
        println("PASS: replacement cancels the old response and plays only the new response")

        val errorDone = CountDownLatch(1)
        val errorResult = AtomicReference<Result>()
        AudioTrack.failNextBuild.set(true)
        voice.speak("audio failure") { finished, error -> errorResult.set(Result(finished, error)); errorDone.countDown() }
        waitFor(errorDone, "AudioTrack construction error did not reach the callback")
        check(!errorResult.get().finished && errorResult.get().error?.contains("construction error") == true) {
            "AudioTrack error result was ${errorResult.get()}"
        }
        println("PASS: AudioTrack construction errors are reported for fallback")

        val longText = ("این یک جمله طولانی است؛ قیمت در تاریخ ۱۴۰۳/۰۲/۱۲ اعلام شد. ").repeat(30)
        val chunks = TtsText.chunks(TtsText.prepare(longText))
        check(chunks.size > 1 && chunks.all { it.length <= 300 })
        val longDone = CountDownLatch(1)
        val longResult = AtomicReference<Result>()
        val beforeChunks = FakeSynthesis.generated.size
        voice.speak(longText) { finished, error -> longResult.set(Result(finished, error)); longDone.countDown() }
        waitFor(longDone, "long speech did not complete")
        check(longResult.get() == Result(true, null))
        check(FakeSynthesis.generated.size - beforeChunks == chunks.size)
        check(FakeSynthesis.instances.get() == 1) { "voice model loaded more than once" }
        println("PASS: long Persian text is generated in bounded chunks using one model instance")
        repeat(40) { i ->
            val done = CountDownLatch(1)
            val result = AtomicReference<Result>()
            voice.speak("درخواست شماره $i") { finished, error -> result.set(Result(finished, error)); done.countDown() }
            waitFor(done, "repeated speech did not complete")
            check(result.get() == Result(true, null))
        }
        check(FakeSynthesis.instances.get() == 1) { "repeated requests reloaded the model" }
        println("PASS: 40 sequential requests reuse one fake model instance")
        testAudioSession()
        println("LIMITATION: Android AudioTrack, focus, route events and sherpa synthesis are test doubles, not a device or emulator")
    } finally {
        FakeSynthesis.resume.countDown()
        voice.shutdown()
        voice.shutdown()
    }
    val deadline = System.currentTimeMillis() + 10000
    while (FakeSynthesis.releases.get() == 0 && System.currentTimeMillis() < deadline) Thread.sleep(10)
    check(FakeSynthesis.releases.get() == 1) { "native release must run exactly once" }
    var afterShutdown: Result? = null
    voice.speak("after shutdown") { finished, error -> afterShutdown = Result(finished, error) }
    check(afterShutdown?.finished == false && afterShutdown?.error != null)
    FakeSynthesis.failNextInit.set(true)
    val failedVoice = EmbeddedTts(Context())
    val failedDone = CountDownLatch(1)
    val failed = AtomicReference<Result>()
    failedVoice.speak("سلام") { finished, error -> failed.set(Result(finished, error)); failedDone.countDown() }
    waitFor(failedDone, "low-memory initialization did not report an error")
    check(failed.get().finished == false && failed.get().error?.contains("OutOfMemoryError") == true)
    failedVoice.shutdown()
    println("PASS: idempotent release, post-shutdown requests, and simulated low-memory initialization")
}
