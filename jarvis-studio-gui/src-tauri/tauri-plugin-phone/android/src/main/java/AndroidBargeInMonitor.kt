package com.jarvis.phone

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import androidx.core.content.ContextCompat
import android.Manifest
import android.content.pm.PackageManager
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native barge-in + voice-activity monitor. While NEX is speaking through AudioTrack, this
 * holds ONE AudioRecord opened on `MediaRecorder.AudioSource.VOICE_COMMUNICATION` — the
 * hardware echo-cancelled path the telephony stack uses — and attaches AcousticEchoCanceler
 * and NoiseSuppressor when the device supports them. The energy VAD ([EnergyVad]) then
 * decides, with its own echo-guarded barge ratio, whether a sound is the user speaking over
 * NEX or NEX's own speaker leaking back.
 *
 * Design constraints (Redmi 13X / HyperOS):
 *   - One reusable PCM byte buffer; no allocation per read.
 *   - Blocking read on a dedicated IO thread, never on the main thread (no ANR).
 *   - AEC/NS are optional: a device that refuses an effect still monitors with the VAD.
 *   - Every resource (effects, AudioRecord, thread) is released deterministically.
 *   - The read loop has a bounded failure budget; it never busy-spins.
 */
class AndroidBargeInMonitor(
    private val context: Context,
    private val onBargeIn: () -> Unit,
    private val onSpeechStarted: () -> Unit = {},
    private val onSpeechEnded: () -> Unit = {},
    private val onError: (String) -> Unit = {},
    private val speakingNow: () -> Boolean,
) {
    companion object {
        private const val TAG = "NexBargeIn"
        private const val SAMPLE_RATE = 16_000
        private const val FRAME_MS = 20
        private const val FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS / 1000 // 320
        private const val MAX_CONSECUTIVE_FAILURES = 5
    }

    private val app = context.applicationContext
    private val running = AtomicBoolean(false)
    @Volatile private var worker: Thread? = null
    @Volatile private var recorder: AudioRecord? = null
    private val vad = EnergyVad()
    /** Reused across the whole session: one 20 ms frame buffer, no per-read allocation. */
    private var buffer: ByteArray = ByteArray(FRAME_SAMPLES * 2)
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null

    /** True only while the monitor thread is actually holding the microphone. */
    val active: Boolean get() = running.get()

    /** Start monitoring. Returns false if permission, mic or thread setup fails. */
    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (!running.compareAndSet(false, true)) return true
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            running.set(false)
            onError("RECORD_AUDIO permission is required for barge-in.")
            return false
        }
        return try {
            val min = AudioRecord.getMinBufferSize(
                SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
            )
            require(min > 0) { "Device does not support 16 kHz mono input." }
            val rec = AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(min, buffer.size * 2),
            )
            recorder = rec
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                releaseRecorder()
                running.set(false)
                onError("Barge-in AudioRecord could not initialize.")
                return false
            }
            attachEffects(rec.audioSessionId)
            rec.startRecording()
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                releaseRecorder()
                running.set(false)
                onError("Barge-in AudioRecord did not enter the recording state.")
                return false
            }
            vad.reset()
            worker = Thread({ pump() }, "nex-barge-in").apply {
                isDaemon = true
                start()
            }
            true
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "Barge-in monitor failed to start", error)
            releaseRecorder()
            running.set(false)
            onError(error.message ?: "Barge-in monitor unavailable.")
            false
        }
    }

    /** Deterministically stop and release every audio resource. Safe to call repeatedly. */
    fun stop() {
        if (!running.getAndSet(false)) {
            // Still ensure a stray worker cannot linger after a partial start.
            releaseRecorder()
            return
        }
        try { worker?.interrupt() } catch (_: Throwable) { }
        try { recorder?.let { if (it.recordingState == AudioRecord.RECORDSTATE_RECORDING) it.stop() } } catch (_: Throwable) { }
        worker = null
        releaseRecorder()
    }

    private fun pump() {
        var failures = 0
        val samples = ShortArray(FRAME_SAMPLES)
        try {
            while (running.get() && !Thread.currentThread().isInterrupted) {
                val rec = recorder ?: break
                // Blocking read on the IO thread: no busy-wait, no allocation.
                val read = try {
                    rec.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
                } catch (error: Throwable) {
                    android.util.Log.w(TAG, "Barge-in read failed", error)
                    -1
                }
                if (read <= 0) {
                    failures += 1
                    if (failures >= MAX_CONSECUTIVE_FAILURES) {
                        onError("Barge-in microphone stopped delivering audio.")
                        break
                    }
                    try { Thread.sleep(10L) } catch (_: InterruptedException) { Thread.currentThread().interrupt(); break }
                    continue
                }
                failures = 0
                // Convert this frame into the reused ShortArray for RMS, bounds-checked.
                val frames = minOf(read, buffer.size) / 2
                for (i in 0 until frames) {
                    val lo = buffer[i * 2].toInt() and 0xff
                    val hi = buffer[i * 2 + 1].toInt()
                    samples[i] = ((hi shl 8) or lo).toShort()
                }
                val rms = vad.rms(samples, frames)
                val event = vad.tick(rms, FRAME_MS, speakingNow())
                when (event) {
                    VadEvent.BARGE_IN -> safe { onBargeIn() }
                    VadEvent.SPEECH_STARTED -> safe { onSpeechStarted() }
                    VadEvent.SPEECH_ENDED -> safe { onSpeechEnded() }
                    VadEvent.NONE -> Unit
                }
            }
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "Barge-in monitor loop ended", error)
            if (running.get()) onError(error.message ?: "Barge-in monitor stopped.")
        } finally {
            running.set(false)
            releaseRecorder()
        }
    }

    private fun attachEffects(sessionId: Int) {
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                aec = AcousticEchoCanceler.create(sessionId)?.apply {
                    enabled = true
                    if (!enabled) release()
                }
            }
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "AEC unavailable", error)
            aec = null
        }
        try {
            if (NoiseSuppressor.isAvailable()) {
                ns = NoiseSuppressor.create(sessionId)?.apply {
                    enabled = true
                    if (!enabled) release()
                }
            }
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "NoiseSuppressor unavailable", error)
            ns = null
        }
    }

    /** Release effects first, then the recorder, in a fixed order every time. */
    private fun releaseRecorder() {
        try { aec?.enabled = false } catch (_: Throwable) { }
        try { aec?.release() } catch (_: Throwable) { }
        aec = null
        try { ns?.enabled = false } catch (_: Throwable) { }
        try { ns?.release() } catch (_: Throwable) { }
        ns = null
        val rec = recorder
        recorder = null
        if (rec != null) {
            try { if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) rec.stop() } catch (_: Throwable) { }
            try { rec.release() } catch (_: Throwable) { }
        }
    }

    private inline fun safe(block: () -> Unit) {
        try { block() } catch (error: Throwable) { android.util.Log.w(TAG, "Barge-in callback failed", error) }
    }
}
