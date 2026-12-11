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
        println("LIMITATION: Android AudioTrack and sherpa synthesis are test doubles, not a device or emulator")
    } finally {
        FakeSynthesis.resume.countDown()
        voice.shutdown()
    }
}
