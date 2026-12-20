package com.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKittenModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsMatchaModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsPocketModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsSupertonicModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsZipVoiceModelConfig
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * The app's own Persian voice — no phone engine needed, no network.
 *
 * sherpa-onnx runs the Piper fa_IR «ganji_adabi» voice (int8) that `scripts/fetch-tts-fa.mjs`
 * fetched into the APK; the sound streams to an AudioTrack sentence by sentence while the rest is
 * still being made. Loading and synthesis run on a single background thread so the UI (and the
 * first answer) is never kept waiting on the main thread.
 *
 * This class is compiled **only** when the engine AAR is present (see the plugin's
 * build.gradle.kts), and `PhonePlugin` instantiates it by reflection — an APK built without the
 * voice simply uses the phone's own TextToSpeech engine.
 */
class EmbeddedTts(context: Context) : EmbeddedSpeaker {

    private val appContext = context.applicationContext
    private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    private val ready = CountDownLatch(1)
    private val turn = AtomicInteger()
    private val closed = AtomicBoolean()

    @Volatile
    private var engine: OfflineTts? = null

    @Volatile
    private var failure: String? = null

    @Volatile
    private var track: AudioTrack? = null

    init {
        if (!TtsFiles.shipped(appContext)) {
            failure = "no built-in voice in this APK"
            ready.countDown()
        } else {
            worker.execute { load() }
        }
    }

    private fun load() {
        try {
            val dir = TtsFiles.ensure(appContext)
            // Same construction the sherpa-onnx Android sample uses for a Piper voice: the model
            // plus its tokens, and espeak-ng-data for the text→phoneme front end.
            val vits = OfflineTtsVitsModelConfig(
                File(dir, "model.onnx").absolutePath,
                "",
                File(dir, "tokens.txt").absolutePath,
                File(dir, "espeak-ng-data").absolutePath,
                "",
                0.667f,
                0.8f,
                1.0f,
            )
            val model = OfflineTtsModelConfig(
                vits,
                OfflineTtsMatchaModelConfig(),
                OfflineTtsKokoroModelConfig(),
                OfflineTtsZipVoiceModelConfig(),
                OfflineTtsKittenModelConfig(),
                OfflineTtsPocketModelConfig(),
                OfflineTtsSupertonicModelConfig(),
                maxOf(1, minOf(4, Runtime.getRuntime().availableProcessors() / 2)),
                false,
                "cpu",
            )
            engine = OfflineTts(null, OfflineTtsConfig(model, "", "", 1, 0.2f))
        } catch (t: Throwable) {
            // UnsatisfiedLinkError on a phone whose ABI was not shipped, a full disk, …
            failure = t.javaClass.simpleName + ": " + t.message
        } finally {
            ready.countDown()
        }
    }

    override fun ok(): Boolean = failure == null

    override fun error(): String? = failure

    override fun speak(text: String, speed: Float, onDone: (finished: Boolean, error: String?) -> Unit) {
        if (closed.get()) {
            onDone(false, "the built-in voice is shut down")
            return
        }
        val mine = turn.incrementAndGet()
        halt()
        try {
            worker.execute {
                try {
                    if (!ready.await(LOAD_TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                        onDone(false, "timed out loading the built-in voice")
                        return@execute
                    }
                } catch (_: InterruptedException) {
                    onDone(false, null)
                    return@execute
                }
                if (turn.get() != mine) {
                    onDone(false, null)
                    return@execute
                }
                val current = engine
                if (current == null) {
                    onDone(false, failure ?: "the built-in voice is not ready")
                    return@execute
                }
                try {
                    play(mine, TtsText.prepare(text), current, speed.coerceIn(0.8f, 1.2f), onDone)
                } catch (t: Throwable) {
                    // AudioTrack construction and text preparation can fail before play's cleanup block.
                    onDone(false, t.javaClass.simpleName + ": " + t.message)
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            onDone(false, "the built-in voice is shut down")
        }
    }

    override fun stop() {
        turn.incrementAndGet()
        halt()
    }

    override fun shutdown() {
        if (!closed.compareAndSet(false, true)) return
        stop()
        // Never free the native engine while generateWithCallback is using it. The single worker
        // serializes release after any interrupted generation and any already queued requests.
        try {
            worker.execute {
                engine?.release()
                engine = null
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // shutdown() was already called.
        }
        worker.shutdown()
    }

    private fun halt() {
        val current = track ?: return
        try {
            current.pause()
            current.flush()
        } catch (_: IllegalStateException) {
            // already released
        }
    }

    private fun play(
        mine: Int,
        text: String,
        tts: OfflineTts,
        speed: Float,
        onDone: (finished: Boolean, error: String?) -> Unit,
    ) {
        if (turn.get() != mine || text.isEmpty()) {
            // An empty cleaned segment is complete, not cancelled; the next segment may play.
            onDone(turn.get() == mine, null)
            return
        }
        val rate = tts.sampleRate()
        val minBuffer = AudioTrack.getMinBufferSize(
            rate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_FLOAT,
        )
        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                    .setSampleRate(rate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build(),
            )
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(maxOf(minBuffer, rate * 2))
            .build()
        this.track = track
        val frames = longArrayOf(0)
        var completed = false
        var playbackError: String? = null
        try {
            track.play()
            // Each sentence is played as soon as it is made; returning 0 stops the engine when a
            // newer answer arrived meanwhile.
            // A returned GeneratedAudio may retain a whole request even with a callback.
            // Bound native generation per chunk to limit peak memory on long responses.
            for (chunk in TtsText.chunks(text)) {
                if (turn.get() != mine) break
                tts.generateWithCallback(chunk, 0, speed) { samples ->
                    if (turn.get() != mine) return@generateWithCallback 0
                    var offset = 0
                    while (offset < samples.size && turn.get() == mine) {
                        val written = track.write(samples, offset, samples.size - offset, AudioTrack.WRITE_BLOCKING)
                        if (written <= 0) throw IllegalStateException("AudioTrack write failed: $written")
                        offset += written
                        frames[0] += written.toLong()
                    }
                    if (turn.get() == mine) 1 else 0
                }
            }
            if (turn.get() == mine) {
                // A breath of silence: the voice ends abruptly otherwise.
                val tail = FloatArray(rate / 5)
                var offset = 0
                while (offset < tail.size && turn.get() == mine) {
                    val written = track.write(tail, offset, tail.size - offset, AudioTrack.WRITE_BLOCKING)
                    if (written <= 0) throw IllegalStateException("AudioTrack tail write failed: $written")
                    offset += written
                    frames[0] += written.toLong()
                }
                val until = System.currentTimeMillis() + frames[0] * 1000 / rate + 2000
                while (
                    turn.get() == mine &&
                    track.playbackHeadPosition < frames[0] &&
                    System.currentTimeMillis() < until
                ) {
                    Thread.sleep(30)
                }
                if (turn.get() == mine && track.playbackHeadPosition.toLong() < frames[0]) {
                    throw IllegalStateException("AudioTrack did not finish playback before its deadline")
                }
            }
            completed = turn.get() == mine
        } catch (t: Throwable) {
            playbackError = t.javaClass.simpleName + ": " + t.message
        } finally {
            this.track = null
            try {
                track.stop()
            } catch (_: IllegalStateException) {
                // already stopped
            }
            try {
                track.release()
            } catch (_: IllegalStateException) {
                // already released
            }
        }
        // Release the AudioTrack before the conversation loop can reopen the microphone.
        onDone(completed && turn.get() == mine, playbackError)
    }

    private companion object {
        /** Long enough for a cold model load on a slow phone; a timeout falls back to the system voice. */
        const val LOAD_TIMEOUT_SECONDS = 20L
    }
}
