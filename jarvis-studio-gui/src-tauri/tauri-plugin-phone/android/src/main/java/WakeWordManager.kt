package com.jarvis.phone

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Local Nex keyword decoding, sharing one 16 kHz microphone with command capture.
 * No English/Jarvis acoustic detector, cloud polling or second audio recorder. */
class WakeWordManager internal constructor(
    private val context: Context,
    private val onDetected: (score: Float, preRoll: ShortArray) -> Unit,
    /** The latest detection's clip: up to 3 s before it plus the command that followed,
     *  until [CommandCapture] heard it end or [stop]. `speech` is false when nothing past
     *  the wake word sounded like speech. */
    private val onClip: (audio: ShortArray, speech: Boolean) -> Unit,
    private val acknowledging: () -> Boolean = { false },
    private val onReady: (recordingState: Int) -> Unit = {},
    private val onModelReady: () -> Unit = {},
    private val onFailure: (String) -> Unit = {},
    private val onAudioStage: (String) -> Unit = {},
    /** Probe initial PCM only for a post-speech re-arm; leave first-wake startup unchanged. */
    private val verifyStartupAudio: Boolean = false,
    /** Decoder factory; production default is the on-device Persian Vosk spotter. */
    private val engineFactory: (Context) -> WakeEngine = { PersianWakeSpotter(it) },
) {
    companion object {
        private const val TAG = "JarvisWW"
        private const val SAMPLE_RATE = 16_000
        /** Small 80 ms PCM micro-buffer shared by keyword decoding and command capture. */
        private const val CHUNK = 1280
        // 0.35 (was 0.4): genuine "Nex" peaks ~0.6–0.99 on-device while ambient
        // noise sat ≤0.26 in testing, so a slightly lower bar fires a touch sooner and
        // catches softer/faster utterances. Conversation can clear it too; the pre-roll
        // check in wakeword.ts is what rejects those.
        private const val PREFS = "jarvis_wake"
        private const val KEY_SENSITIVITY = "sensitivity"

        fun setSensitivity(context: Context, level: Int): Boolean {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val normalized = WakeSensitivity.normalize(level)
            if (prefs.getInt(KEY_SENSITIVITY, WakeSensitivity.DEFAULT_LEVEL) == normalized) return true
            return prefs.edit().putInt(KEY_SENSITIVITY, normalized).commit()
        }

        private fun threshold(context: Context): Float = WakeSensitivity.thresholdFor(
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getInt(KEY_SENSITIVITY, WakeSensitivity.DEFAULT_LEVEL),
        )
        private const val COOLDOWN_MS = 3_000L
        /** 3 s of history: "Nex" plus room for a slow speaker. */
        private const val PRE_ROLL_SAMPLES = SAMPLE_RATE * 3

        /** Outlives any one manager: release() cancels [scope] right after stop(). */
        private val reaper = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    }

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, failure ->
            microphoneActive = false
            lastError = "${failure.javaClass.simpleName}: ${failure.message ?: "wake coroutine failed"}"
            android.util.Log.e(TAG, "uncaught wake-manager failure", failure)
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                try { onFailure("REARM_EX:${failure.javaClass.simpleName}") }
                catch (callbackFailure: Throwable) {
                    android.util.Log.e(TAG, "wake-manager failure callback threw", callbackFailure)
                }
            }
        },
    )
    /** Recording + inference. Ours, so [stop] can wait for it before closing the models. */
    private var job: Job? = null
    @Volatile private var microphoneActive = false
    /** True only after AudioRecord has entered RECORDSTATE_RECORDING. */
    val hasActiveJob: Boolean
        get() = job?.isActive == true
    val isListening: Boolean
        get() = hasActiveJob && microphoneActive
    private val ring = PreRollRing(PRE_ROLL_SAMPLES)
    private val noise = NoiseFloor()
    /** The command being recorded after a detection (null = idle-listening). */
    private var capture: CommandCapture? = null

    /** True while a detection's command is still being recorded. */
    val capturing: Boolean
        @Synchronized get() = capture != null

    @Synchronized
    private fun beginCapture() {
        capture = CommandCapture(ring.snapshot(), SAMPLE_RATE)
        noise.hold()
    }

    /** Feed the capture; the finished one once its command is over (or [force]d by stop). */
    @Synchronized
    private fun advanceCapture(chunk: ShortArray?, loud: Boolean, force: Boolean, maskPlayback: Boolean = false): CommandCapture? {
        val c = capture ?: return null
        val done = (chunk != null && c.add(chunk, loud, maskPlayback)) || force
        if (!done) return null
        capture = null
        noise.release()
        android.util.Log.i(
            TAG,
            "command end speech=${c.speech} rms=${"%.4f".format(noise.lastRms)} floor=${"%.4f".format(noise.floor)}",
        )
        return c
    }

    /** Set right before returning false from [start] — the real reason the engine
     *  didn't come up, so the caller can tell a genuine mic/permission problem
     *  apart from e.g. a one-off model-asset failure instead of blaming
     *  "microphone access" for everything indiscriminately. */
    @Volatile var lastError: String? = null
        private set

    @Synchronized
    fun start(): Boolean {
        val previous = job
        if (previous?.isActive == true) return true
        // A successful wake deliberately exits the flow and leaves its completed Job in
        // this object. A restart must clear that stale handle or it will claim success
        // without reopening AudioRecord.
        if (previous != null) {
            job = null
            microphoneActive = false
        }
        lastError = null
        return try {
            require(
                ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED,
            ) { "RECORD_AUDIO permission is required for wake word detection" }
            job = scope.launch {
                // Load/copy off the UI thread. The same PCM stream drives both engines.
                val persian = try {
                    WakeModelReadiness.initialize(
                        factory = { engineFactory(context.applicationContext) },
                        ready = onModelReady,
                    )
                }
                catch (error: Exception) {
                    lastError = "Persian Nex model unavailable: ${error.message}"
                    android.util.Log.e(TAG, lastError, error)
                    withContext(Dispatchers.Main) { onFailure(lastError!!) }
                    return@launch
                } catch (error: LinkageError) {
                    lastError = "Nex native decoder unavailable: ${error.message}"
                    android.util.Log.e(TAG, lastError, error)
                    withContext(Dispatchers.Main) { onFailure(lastError!!) }
                    return@launch
                }
                var wakeDetected = false
                try {
                    var lastFire = 0L
                    var matchingFrames = 0
                    val decodeGate = WakeDecodeGate()
                    var decoding = false
                    var previousChunk: ShortArray? = null
                    val recovery = WakeRecoveryBudget()
                    // Healthy reads block on the hardware. Only failures retry, with
                    // bounded exponential backoff and no restart loop after denial.
                    while (isActive) {
                        try {
                            mic().collect { chunk ->
                                ring.write(chunk)
                                val now = android.os.SystemClock.elapsedRealtime()
                                recovery.progress(now)
                                val loud = noise.loud(chunk)
                                advanceCapture(chunk, loud, force = false, maskPlayback = acknowledging())?.let { c ->
                                    withContext(Dispatchers.Main) { onClip(c.audio(), c.speech) }
                                }
                                val decodeNow = decodeGate.active(now, loud) && !capturing && now - lastFire >= COOLDOWN_MS
                                val heard = if (decodeNow) {
                                    try {
                                        if (!decoding) previousChunk?.let { persian.accept(it) }
                                        persian.accept(chunk)
                                    }
                                    catch (error: Exception) {
                                        android.util.Log.w(TAG, "Nex decode failed", error)
                                        persian.reset()
                                        false
                                    }
                                } else {
                                    if (decoding) persian.reset()
                                    false
                                }
                                decoding = decodeNow
                                previousChunk = chunk
                                matchingFrames = if (heard) matchingFrames + 1 else 0
                                val sensitivity = threshold(context)
                                val requiredFrames = if (sensitivity >= 0.6f) 3 else if (sensitivity >= 0.4f) 2 else 1
                                val persianWake = heard && matchingFrames >= requiredFrames
                                if (persianWake && now - lastFire >= COOLDOWN_MS && !capturing) {
                                    lastFire = now
                                    android.util.Log.i(TAG, "NEX DETECTION")
                                    persian.reset()
                                    // Stop the flow first. flowOn joins its producer and mic()
                                    // finally releases AudioRecord BEFORE the service plays janam.
                                    MicrophoneOwnership.beginConversation()
                                    // Unblock the producer's READ_BLOCKING before flowOn
                                    // waits for its finally; never join a still-blocked read.
                                    try { recorder?.stop() } catch (_: RuntimeException) { }
                                    throw WakeHandoff()
                                }
                            }
                        } catch (_: WakeHandoff) {
                            // Do not start janam/STT inside the collector: first unwind mic(),
                            // which stops and releases AudioRecord, effects, and its exclusive
                            // MicrophoneOwnership lease in finally.
                            wakeDetected = true
                            break // DORMANT: this manager never captures commands/re-arms itself
                        } catch (e: Exception) {
                            if (!isActive) break
                            microphoneActive = false
                            lastError = e.message ?: e.javaClass.simpleName
                            android.util.Log.w(TAG, "microphone hiccup: ${lastError}")
                            val retry = if (e is SecurityException || e is MicrophoneSilenced) null else recovery.failureDelayMs()
                            if (retry == null) {
                                withContext(Dispatchers.Main) { onFailure(lastError ?: "Wake microphone unavailable") }
                                break
                            }
                            delay(retry)
                        }
                    }
                } finally {
                    try { persian.close() } catch (error: Exception) {
                        android.util.Log.w(TAG, "Persian wake cleanup failed", error)
                    }
                }
                if (wakeDetected && isActive) {
                    val completedWakeJob = currentCoroutineContext()[Job]
                    reaper.launch {
                        // Use a short first join, then wait without a false-success timeout.
                        // Never announce the wake while the read coroutine owns AudioRecord.
                        val exitedQuickly = withTimeoutOrNull(200L) { completedWakeJob?.join(); true } == true
                        if (!exitedQuickly) completedWakeJob?.join()
                        withContext(Dispatchers.Main) { onDetected(1f, ring.snapshot()) }
                    }
                }
            }
            android.util.Log.i(TAG, "listening")
            true
        } catch (e: Exception) {
            lastError = e.message ?: e.javaClass.simpleName
            android.util.Log.e(TAG, "start() failed: ${e.javaClass.simpleName}: ${e.message}", e)
            stop()
            false
        }
    }

    /** 16 kHz mono PCM in 80 ms chunks, recorded on the IO pool so inference never
     *  holds up the microphone (the library's AudioRecorder, minus the float copy). */
    private class WakeHandoff : RuntimeException()
    @Volatile private var recorder: AudioRecord? = null
    @Volatile private var retiring: Job? = null

    private class MicrophoneSilenced : IllegalStateException("Android silenced the wake microphone; open NEX and check microphone access.")

    @SuppressLint("MissingPermission") // checked in start()
    private fun mic(): Flow<ShortArray> = flow {
        val ownership = MicrophoneOwnership.acquireWake()
            ?: throw IllegalStateException("Wake microphone is DORMANT or already owned")
        try {
        try { onAudioStage("AR_INIT") } catch (failure: Throwable) { android.util.Log.e(TAG, "AR_INIT telemetry failed", failure) }
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, CHUNK * 4),
        )
        recorder = rec
        var effects: MicrophoneEffectRack? = null
        try {
            // Everything after AudioRecord construction is covered by this finally,
            // including vendor Errors from effects/start/read, so no dead handle remains.
            check(rec.state == AudioRecord.STATE_INITIALIZED) {
                "AudioRecord is not initialized (state=${rec.state}); replacing recorder"
            }
            // Optional hardware effects: unsupported devices still record; never synthesize gain
            // by clipping PCM. Release effects together with their one AudioRecord session.
            effects = MicrophoneEffectRack { name ->
                android.util.Log.w(TAG, "Optional microphone effect unavailable or refused: $name")
            }
            fun optionalEffect(name: String, create: () -> android.media.audiofx.AudioEffect?) {
                effects?.attach(name) {
                    create()?.let { effect ->
                        object : MicrophoneEffect {
                            override fun enable(): Boolean =
                                effect.setEnabled(true) == android.media.audiofx.AudioEffect.SUCCESS && effect.enabled
                            override fun release() = effect.release()
                        }
                    }
                }
            }
            optionalEffect("AGC") {
                if (android.media.audiofx.AutomaticGainControl.isAvailable())
                    android.media.audiofx.AutomaticGainControl.create(rec.audioSessionId) else null
            }
            optionalEffect("NS") {
                if (android.media.audiofx.NoiseSuppressor.isAvailable())
                    android.media.audiofx.NoiseSuppressor.create(rec.audioSessionId) else null
            }
            optionalEffect("AEC") {
                if (android.media.audiofx.AcousticEchoCanceler.isAvailable())
                    android.media.audiofx.AcousticEchoCanceler.create(rec.audioSessionId) else null
            }
            val buf = ShortArray(CHUNK)
            val progress = WakeReadProgress()
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO)
            try { onAudioStage("AR_STARTING") } catch (failure: Throwable) { android.util.Log.e(TAG, "AR_STARTING telemetry failed", failure) }
            if (verifyStartupAudio) {
                try { onAudioStage("REARM_HEALTH") }
                catch (failure: Throwable) { android.util.Log.e(TAG, "re-arm health telemetry failed", failure) }
            }
            rec.startRecording()
            val recordingState = rec.recordingState
            check(recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                "AudioRecord did not enter the recording state (state=$recordingState)"
            }
            val recordingStartedAt = android.os.SystemClock.elapsedRealtime()
            val startupSignal = if (verifyStartupAudio) StartupAudioSignalGuard() else null
            lastError = null
            microphoneActive = true
            var readinessReported = false
            while (currentCoroutineContext().isActive) {
                // Do not feed privacy-silenced zero PCM into a fake "listening" state.
                if (android.os.Build.VERSION.SDK_INT >= 29 && rec.activeRecordingConfiguration?.isClientSilenced == true)
                    throw MicrophoneSilenced()
                val n = rec.read(buf, 0, CHUNK, AudioRecord.READ_BLOCKING)
                // Every negative AudioRecord error tears down this whole flow collection;
                // its finally releases the old record and the outer bounded retry creates
                // a fresh AudioRecord after backoff instead of spinning on a dead handle.
                if (n < 0) {
                    android.util.Log.w(TAG, "AudioRecord.read failed code=$n; recreating recorder")
                    throw IllegalStateException("AudioRecord.read failed: code=$n")
                }
                check(progress.accept(n)) { "AudioRecord made no progress (read=$n)" }
                if (n > 0) {
                    if (startupSignal?.shouldRecreate(
                            android.os.SystemClock.elapsedRealtime() - recordingStartedAt,
                            buf,
                            n,
                        ) == true
                    ) {
                        android.util.Log.w(TAG, "re-arm PCM remained digitally silent for ${android.os.SystemClock.elapsedRealtime() - recordingStartedAt}ms; recreating AudioRecord")
                        throw IllegalStateException("MutedAudioPipeline: all-zero PCM during re-arm startup probe")
                    }
                    if (!readinessReported) {
                        check(rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "AudioRecord stopped before first buffer" }
                        readinessReported = true
                        withContext(Dispatchers.Main) { onReady(recordingState) }
                    }
                    emit(buf.copyOf(n))
                } else delay(80L)
            }
        } finally {
            microphoneActive = false
            try { if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) rec.stop() }
            catch (_: Throwable) { }
            try { effects?.release() } catch (error: Throwable) {
                android.util.Log.w(TAG, "microphone effect cleanup failed", error)
            }
            try { rec.release() } catch (error: Throwable) {
                android.util.Log.w(TAG, "AudioRecord cleanup failed", error)
            }
            if (recorder === rec) recorder = null
            try { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DEFAULT) }
            catch (_: Throwable) { }
        }
        } finally { MicrophoneOwnership.release(ownership) }
    }.flowOn(Dispatchers.IO)

    fun stop() {
        microphoneActive = false
        // Drop interrupted command audio; never flush it as another wake/command.
        val j = job ?: retiring
        job = null
        retiring = j
        j?.cancel()
        // Unblock READ_BLOCKING off the UI thread, then wait for the IO finally.
        reaper.launch {
            // stop() unblocks AudioRecord.READ_BLOCKING; only the reader's finally block
            // releases the hardware handle and clears recorder. Keep this off Main.
            try { recorder?.stop() } catch (_: RuntimeException) { }
            j?.cancelAndJoin()
        }
    }

    fun awaitReleased(completed: () -> Unit) {
        val j = job ?: retiring
        reaper.launch {
            // Give the blocking-read thread the requested short join window first. A
            // timeout is not permission to hand off: wait for its finally block to
            // release the driver before reporting readiness.
            val exitedQuickly = withTimeoutOrNull(200L) { j?.join(); true } == true
            if (!exitedQuickly) j?.join()
            withContext(Dispatchers.Main) { completed() }
        }
    }

    suspend fun awaitReleasedBounded(timeoutMs: Long = 300L): Boolean {
        val j = job ?: retiring
        return withTimeoutOrNull(timeoutMs) { j?.join(); true } ?: false
    }

    fun release() { stop(); scope.cancel() }
}
