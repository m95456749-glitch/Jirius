package com.jarvis.phone

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/** One request-scoped AudioRecord capture. Never delegates to RecognitionService. */
internal class NativeAudioCapture(
    private val onFinished: (String, String, Boolean, ByteArray?) -> Unit,
    private val isMasked: () -> Boolean = { false },
    /** Diagnostics only (NEX-M7-04): stage, attemptId, status, reason, durationMs, bytes. Default is a no-op. */
    private val emit: (String, String, String, String, Long, Int) -> Unit = { _, _, _, _, _, _ -> },
) {
    /** Emit wrapper: never throws, never blocks the voice path. Attempt ids are sanitized to the sink format. */
    private fun ev(stage: String, id: String, status: String = "success", reason: String = "none", durationMs: Long = -1, bytes: Int = -1) {
        try { emit(stage, safeAttemptId(id), status, reason, durationMs, bytes) } catch (_: Throwable) { }
    }

    private val lock = Any()
    private var requestId = ""
    private var recorder: AudioRecord? = null
    private var reader: Thread? = null
    private var stopRequested = AtomicBoolean(false)
    private var started = false
    private var done = true
    private var transcriptBytes: ByteArray? = null
    private var error = ""
    // Live VAD onset of the current session (set on the record thread, read by poll). Lets the
    // WebView know that speech is already in progress before the capture finishes.
    @Volatile private var speechLive = false

    /** Source of the capture that is currently requested or active ("unknown" when not given). */
    @Volatile var requestedSource: String = "unknown"
        private set
    // Set by cancel(): lets the follow-up result tell "cancelled" from "idle" (stopped with no speech).
    @Volatile private var cancelRequested = false

    fun start(id: String, seed: ShortArray = shortArrayOf(), source: String = "unknown"): Map<String, Any> {
        var failure: Throwable? = null
        val result = synchronized(lock) {
            require(id.isNotBlank() && id.length <= 100) { "Invalid capture session id." }
            // A second start while active is a caller error and must NOT report a finish: that would
            // release the pause owned by the capture that is still running.
            check(done) { "An AudioRecord capture is already active." }
            ev("CAPTURE_REQUESTED", id)
            requestId = id
            requestedSource = captureSourceLabel(source)
            if (requestedSource == "follow_up") ev("FOLLOW_UP_REQUESTED", id)
            cancelRequested = false
            done = false
            started = false
            error = ""
            transcriptBytes = null
            speechLive = false
            stopRequested = AtomicBoolean(false)
            try {
                openAndStartLocked(id, seed)
            } catch (t: Throwable) {
                // Startup failure: release ownership so the next start works without cancel().
                ev("CAPTURE_ERROR", id, "error", "start_failed")
                if (requestedSource == "follow_up") ev("FOLLOW_UP_RESULT", id, "error", "start_failed")
                failure = t
                recorder = null
                reader = null
                started = false
                done = true
                requestId = ""
                transcriptBytes = null
                null
            }
        }
        failure?.let { t ->
            // Report exactly once so the owner (PhonePlugin audioCapture.onFinished) ends the wake pause.
            onFinished(id, t.message ?: t.javaClass.simpleName, false, null)
            throw t
        }
        return result ?: error("Audio capture start produced no result.")
    }

    private fun openAndStartLocked(id: String, seed: ShortArray): Map<String, Any> {
        val min = AudioRecord.getMinBufferSize(
            AudioCaptureFormat.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        require(min > 0) { "AudioRecord reported an invalid minimum buffer size." }
        ev("AUDIORECORD_CREATE_START", id)
        val createdAt = System.nanoTime()
        val local = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            AudioCaptureFormat.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, AudioCaptureFormat.CHUNK_SAMPLES * 4),
        )
        ev("AUDIORECORD_CREATE_END", id, durationMs = (System.nanoTime() - createdAt) / 1_000_000L)
        recorder = local
        try {
            val initialized = local.state == AudioRecord.STATE_INITIALIZED
            ev(if (initialized) "AUDIORECORD_INITIALIZED" else "AUDIORECORD_INIT_ERROR", id,
                if (initialized) "success" else "error", if (initialized) "none" else "audio_record_init_failed")
            check(initialized) { "AudioRecord initialization failed." }
            ev("START_RECORDING_START", id)
            val startedAt = System.nanoTime()
            try {
                local.startRecording()
                check(local.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "AudioRecord did not start." }
            } catch (t: Throwable) {
                ev("START_RECORDING_END", id, "error", "start_recording_failed", (System.nanoTime() - startedAt) / 1_000_000L)
                throw t
            }
            ev("START_RECORDING_END", id, durationMs = (System.nanoTime() - startedAt) / 1_000_000L)
        } catch (t: Throwable) {
            try { local.release() } catch (_: Throwable) { }
            throw t
        }
        started = true
        val idAtStart = id
        val followUp = requestedSource == "follow_up"
        reader = Thread({ recordLoop(local, idAtStart, seed, followUp) }, "NexAudioCapture").apply {
            priority = Thread.MAX_PRIORITY
            start()
        }
        return mapOf("ok" to true, "id" to id, "done" to false, "listening" to true)
    }

    private fun recordLoop(local: AudioRecord, id: String, seed: ShortArray, followUp: Boolean) {
        val preRoll = CapturePreRollBuffer(AudioCaptureFormat.SAMPLE_RATE * AudioCaptureFormat.PRE_ROLL_MS / 1000)
        val output = ShortArrayOutputStream()
        val vad = AudioCaptureVad(trailingSilenceMs = AudioCaptureFormat.TRAILING_SILENCE_MS)
        var copiedPreRoll = false
        val chunk = ShortArray(AudioCaptureFormat.CHUNK_SAMPLES)
        var failure = ""
        var firstFrameSeen = false
        var speechSeen = false
        var followUpReadySeen = false
        var followUpFirstFrameSeen = false
        try {
            while (!stopRequested.get()) {
                val n = local.read(chunk, 0, chunk.size, AudioRecord.READ_BLOCKING)
                if (n < 0) throw IllegalStateException("AudioRecord.read failed ($n).")
                if (n == 0) continue
                // FOLLOW_UP_READY: the first PCM read after startRecording returned RECORDSTATE_RECORDING.
                // Defined by the read itself, never by a timer. Masked (ack/playback) reads count, because
                // READY is not playback resolution and never depends on the mask.
                if (followUp && !followUpReadySeen) { followUpReadySeen = true; ev("FOLLOW_UP_READY", id) }
                if (isMasked()) continue // acknowledgement/playback must not enter user audio or VAD
                // Once per capture, never per frame.
                if (!firstFrameSeen) { firstFrameSeen = true; ev("FIRST_PCM_FRAME", id) }
                if (followUp && !followUpFirstFrameSeen) { followUpFirstFrameSeen = true; ev("FOLLOW_UP_FIRST_PCM_FRAME", id) }
                val ended = vad.accept(chunk, n)
                if (vad.speechStarted) speechLive = true
                if (vad.speechStarted && !speechSeen) { speechSeen = true; ev("SPEECH_STARTED", id) }
                preRoll.add(chunk, n)
                if (vad.speechStarted) {
                    if (!copiedPreRoll) {
                        seed.forEach(output::write)
                        preRoll.snapshot().forEach(output::write)
                        copiedPreRoll = true
                    } else {
                        for (i in 0 until n) output.write(chunk[i])
                    }
                }
                if (ended) { ev("LAST_SPEECH", id); break }
            }
        } catch (t: Throwable) {
            if (!stopRequested.get()) failure = t.message ?: t.javaClass.simpleName
        } finally {
            try { if (local.recordingState == AudioRecord.RECORDSTATE_RECORDING) local.stop() } catch (_: Throwable) { }
            try { local.release() } catch (_: Throwable) { }
            if (failure.isNotEmpty()) ev("CAPTURE_ERROR", id, "error", "read_failed")
            ev("READER_STOPPED", id, if (failure.isEmpty()) "success" else "error", if (failure.isEmpty()) "none" else "read_failed")
            val pcm = if (vad.speechStarted && failure.isEmpty()) pcm16Wav(output.toShortArray(), AudioCaptureFormat.SAMPLE_RATE) else null
            if (pcm != null) {
                val samples = output.toShortArray().size
                ev("WAV_READY", id, bytes = pcm.size, durationMs = samples * 1000L / AudioCaptureFormat.SAMPLE_RATE)
            }
            if (followUp) {
                // One result per follow-up. stt_started is a JS-side fact (STT_START) and not_reached has no native emit point.
                when {
                    failure.isNotEmpty() -> ev("FOLLOW_UP_RESULT", id, "error", "read_failed")
                    pcm != null -> ev("FOLLOW_UP_RESULT", id, "success", "captured")
                    cancelRequested -> ev("FOLLOW_UP_RESULT", id, "skipped", "cancelled")
                    else -> ev("FOLLOW_UP_RESULT", id, "empty", "idle")
                }
            }
            synchronized(lock) {
                if (requestId == id) {
                    recorder = null
                    reader = null
                    started = false
                    done = true
                    error = failure
                    transcriptBytes = pcm
                }
            }
            onFinished(id, failure, pcm != null, pcm)
        }
    }

    fun poll(id: String): Map<String, Any> = synchronized(lock) {
        val owns = requestId == id
        mapOf(
            "ok" to owns,
            "id" to id,
            "done" to (owns && done),
            "listening" to (owns && started && !done),
            "speech" to (owns && transcriptBytes != null),
            "speechStarted" to (owns && speechLive),
            "error" to if (owns) error else "Capture session not found.",
        )
    }

    fun stop(id: String): Map<String, Any> {
        val target: Thread?
        synchronized(lock) {
            check(requestId == id) { "Capture session not found." }
            if (!done) {
                ev("STOP_REQUESTED", id)
                stopRequested.set(true)
                try { recorder?.stop() } catch (_: RuntimeException) { }
            }
            target = reader
        }
        target?.join(2_500L)
        return synchronized(lock) {
            check(done) { "Audio capture is still closing." }
            val wav = transcriptBytes
            mapOf(
                "ok" to true,
                "id" to id,
                "done" to true,
                "speech" to (wav != null),
                "audio" to (wav?.let { android.util.Base64.encodeToString(it, android.util.Base64.NO_WRAP) } ?: ""),
                "error" to error,
            )
        }
    }

    fun cancel(id: String): Map<String, Any> {
        val target: Thread?
        synchronized(lock) {
            if (requestId != id) return mapOf("ok" to false, "id" to id, "done" to true)
            ev("CAPTURE_CANCELLED", id, "skipped", "cancelled")
            cancelRequested = true
            stopRequested.set(true)
            try { recorder?.stop() } catch (_: RuntimeException) { }
            target = reader
        }
        target?.join(2_500L)
        synchronized(lock) {
            transcriptBytes = null
            requestId = ""
            done = true
            return mapOf("ok" to true, "id" to id, "done" to true)
        }
    }

    fun destroy() {
        val id = synchronized(lock) { requestId }
        if (id.isNotEmpty()) cancel(id)
    }

    private class ShortArrayOutputStream {
        private var values = ShortArray(16_000)
        private var size = 0
        fun write(value: Short) {
            if (size == values.size) values = values.copyOf(values.size * 2)
            values[size++] = value
        }
        fun toShortArray() = values.copyOf(size)
    }
}

/** Fixed capture-source labels. Anything else (missing, odd case, free text) becomes "unknown". */
internal fun captureSourceLabel(raw: String?): String = when (raw) {
    "wake", "follow_up", "manual" -> raw
    else -> "unknown"
}

/** Attempt ids leave the device; keep them to the sink's safe charset and length, else a non-reversible hash. */
internal fun safeAttemptId(id: String): String =
    if (id.length in 1..40 && id.all { it.isLetterOrDigit() && it.code < 128 || it == '_' || it == '-' }) id
    else "h" + Integer.toHexString(id.hashCode())
