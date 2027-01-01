package com.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import app.tauri.plugin.JSObject
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel

/**
 * Foreground service that owns the "Hey Nex" listener. Its whole reason to exist:
 * Android will NOT let a background app touch the microphone at all (enforced by
 * AppOpsManager since Android 9, and since Android 14 a foreground service must
 * explicitly declare the "microphone" type or startForeground() throws) — before this,
 * WakeWordManager lived directly on the Tauri Activity/Plugin, so wake-word listening
 * died the instant the screen locked or the app left the foreground. This is the
 * confirmed root cause the user identified live: not a permission bug, an Android
 * background-execution policy this app was never opted into.
 *
 * The always-visible notification below is not optional — it's the OS's own
 * transparency requirement for any app that keeps recording audio while backgrounded,
 * not a design choice this app could remove even if it wanted to.
 */
internal class WakeTurnState {
    private data class Turn(
        val seq: Int,
        var received: Boolean = false,
        var terminal: Boolean = false,
        var deferRearm: Boolean = false,
        var rearmed: Boolean = false,
    )
    private var active: Turn? = null

    @Synchronized fun begin(seq: Int) { require(seq > 0); active = Turn(seq) }
    @Synchronized fun isActive(seq: Int): Boolean = active?.let { it.seq == seq && !it.terminal } == true
    @Synchronized fun acknowledgeReceipt(seq: Int, clipAvailable: Boolean): Boolean {
        val turn = active?.takeIf { it.seq == seq && !it.terminal } ?: return false
        if (!clipAvailable) return false
        turn.received = true // duplicate receipt is idempotent; it does not consume PCM
        return true
    }
    @Synchronized fun complete(seq: Int, deferRearm: Boolean): Boolean {
        val turn = active?.takeIf { it.seq == seq && !it.terminal } ?: return false
        turn.terminal = true // JS ACK/watchdog race has a single winner
        turn.deferRearm = deferRearm
        return true
    }
    /** Only service code calls this; a lease release may claim the single eligible rearm. */
    @Synchronized fun claimRearm(seq: Int): Boolean {
        val turn = active?.takeIf { it.seq == seq && it.terminal && !it.deferRearm && !it.rearmed } ?: return false
        turn.rearmed = true
        return true
    }
    @Synchronized fun releaseDeferredLease(seq: Int): Boolean {
        val turn = active?.takeIf { it.seq == seq && it.terminal && it.deferRearm && !it.rearmed } ?: return false
        turn.deferRearm = false
        turn.rearmed = true
        return true
    }
    @Synchronized fun clear() { active = null }
}

internal object PassiveDiagnosticBoundary {
    /** Output-only event boundary. Listener lookup, serialization, and emit failures are swallowed. */
    fun emitIfListening(hasListener: () -> Boolean, emit: () -> Unit) {
        try { if (hasListener()) emit() } catch (_: Throwable) { /* diagnostics are never control flow */ }
    }
}

class WakeWordService : Service() {

    companion object {
        private const val TAG = "JarvisWW"
        private const val DEBUG_WAKE_TOASTS = true
        /** Test seam for the wake decoder. Production default: the on-device Persian Vosk spotter. */
        @androidx.annotation.VisibleForTesting
        @Volatile internal var wakeEngineFactory: (android.content.Context) -> WakeEngine = { PersianWakeSpotter(it) }
        @Volatile var diagnosticEventSink: ((String, Int, String, String, Long, Long, Int, Int, String) -> Unit)? = null
        fun emitDiagnostic(stage: String, seq: Int, status: String = "success", reasonCode: String = "none", durationMs: Long = -1, bytes: Int = -1, encodedLength: Int = -1, attemptId: String = "") {
            try { diagnosticEventSink?.invoke(stage, seq, status, reasonCode, android.os.SystemClock.elapsedRealtime(), durationMs, bytes, encodedLength, attemptId) } catch (_: Throwable) { }
        }
        /** Lease events (NEX-M7-05): stage, status, reason, outstanding count, durationMs (-1 = none). */
        @Volatile var leaseEventSink: ((String, String, String, Int, Long, Long) -> Unit)? = null
        fun emitLeaseEvent(stage: String, status: String, reasonCode: String, count: Int, durationMs: Long = -1) {
            try { leaseEventSink?.invoke(stage, status, reasonCode, count, android.os.SystemClock.elapsedRealtime(), durationMs) } catch (_: Throwable) { }
        }
        /** Capture-attempt events (NEX-M7-04). Keyed by attemptId; seq is unused (-1). */
        fun emitCaptureEvent(stage: String, attemptId: String, status: String, reasonCode: String, durationMs: Long, bytes: Int) {
            emitDiagnostic(stage, -1, status, reasonCode, durationMs, bytes, -1, attemptId)
        }
        private val wakeTraceStarted = java.util.concurrent.ConcurrentHashMap<Int, Long>()
        private val pluginPollTrace = java.util.concurrent.atomic.AtomicInteger(-1)
        @Volatile private var lastPluginClipState: Boolean? = null

        fun debugWakeTrace(stage: String, seq: Int, detail: String = "") {
            try {
                val now = android.os.SystemClock.elapsedRealtime()
                val started = wakeTraceStarted[seq] ?: now
                android.util.Log.i(TAG, "WAKE_TRACE stage=$stage trace=$seq elapsedMs=${now - started} $detail")
            } catch (_: Throwable) { }
        }

        fun debugPluginPoll(seq: Int) {
            val first = pluginPollTrace.getAndSet(seq) != seq
            debugWakeTrace("PLUGIN_POLL", seq, "first=$first")
            if (first) debugWakeToast("[WAKE PROBE] PLUGIN_POLL trace=$seq")
        }

        fun debugPluginClip(seq: Int, attached: Boolean) {
            val prior = lastPluginClipState
            if (pluginPollTrace.get() != seq || prior != attached) {
                pluginPollTrace.set(seq)
                lastPluginClipState = attached
                debugWakeTrace(if (attached) "CLIP_ATTACHED" else "CLIP_MISSING", seq)
                debugWakeToast("[WAKE PROBE] trace=$seq clip=${if (attached) "attached" else "missing"}")
            } else {
                android.util.Log.d(TAG, "WAKE_TRACE stage=PLUGIN_POLL trace=$seq clipAttached=$attached")
            }
        }

        /** Diagnostic-only: independent of WebView/HUD; never gates capture or handoff. */
        fun debugWakeToast(text: String) {
            if (!DEBUG_WAKE_TOASTS || text.startsWith("[WAKE PROBE]") || text.startsWith("[WAKE ACK]")) return
            try {
                val service = instance ?: return
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    try { android.widget.Toast.makeText(service.applicationContext, text.take(180), android.widget.Toast.LENGTH_LONG).show() }
                    catch (_: Throwable) { }
                }
            } catch (_: Throwable) { }
        }

        // Proactive recycle interval. Root cause never pinned down, and the listen loop
        // has since been rewritten (WakeWordManager, 2026-09-27) — this stays as the
        // safety net until a soak test shows the new loop doesn't need it. The failure
        // signature from logcat review: the old engine's detection Flow could go silently inert — it never
        // throws and never completes, it just stops emitting — while `manager` stays
        // non-null, so `isListening` (manager != null) keeps reporting true forever
        // and the JS poll's self-heal (which only restarts on listening:false) never
        // fires. Rather than chase an exact repro, bound the outage: tear down and
        // recreate the engine on a fixed cadence so a silent stall self-recovers
        // within minutes instead of requiring a full app restart. Only runs while a
        // manager exists, and skipped while it is recording a command (see recycleEngine).
        private const val RECYCLE_INTERVAL_MS = 8 * 60 * 1000L

        @Volatile
        var instance: WakeWordService? = null
        @Volatile private var stoppedByUser = false
        const val CHANNEL_ID = "nex_microphone_ongoing_low_v3"
        const val NOTIF_ID = 4201
        const val WAKE_NOTIF_ID = 4202
        private const val WAKE_CHANNEL_ID = "nex_wake_entry_v1"
        private const val LIFECYCLE_PREFS = "nex_wake_lifecycle_v1"
        private const val ENABLED = "enabled"
        private const val EDGE_TTS_CONSENT = "edgeTtsConsent"
        private const val EDGE_TTS_CONSENT_VERSION = "edge-tts-transcript-v1"
        const val ACTION_STOP = "com.jarvis.phone.WAKEWORD_STOP"
        /** Set by PhonePlugin BEFORE calling [launch] — a companion (not instance)
         *  property so it can be set before the service exists at all:
         *  startForegroundService() returns immediately, while onCreate()/
         *  onStartCommand() run moments later on the main thread. If this lived on
         *  the instance, PhonePlugin would have nowhere to put the callback until
         *  after the service was already up, racing the very first detection. */
        @Volatile
        var onDetected: (() -> Unit)? = null

        /** True once the service is up AND its listener actually started (not just
         *  that onCreate() ran) — what callers need to know "is it really working". */
        val isListening: Boolean
            get() = instance?.manager?.isListening == true

        val currentError: String?
            get() = instance?.manager?.lastError ?: lastError

        /** True while the service owns an engine, including during microphone recovery. */
        val hasManager: Boolean
            get() = instance?.manager != null

        val isStoppedByUser: Boolean
            get() = stoppedByUser

        fun clearUserStop() {
            stoppedByUser = false
        }

        private fun stopByUser() {
            stoppedByUser = true
            clearPendingWake()
            instance?.releaseListeningPower()
            instance?.releaseDetectionPower()
            instance?.releaseNativeSpeechPower()
        }

        /** A detection not yet handed to the WebView, including during a cold UI resume. */
        private val pendingWakeSeq = java.util.concurrent.atomic.AtomicInteger(0)

        fun isWakePending(seq: Int): Boolean = pendingWakeSeq.get() == seq

        @Synchronized
        fun clearPendingWake() {
            pendingWakeSeq.set(0)
            lastPreRoll = null
        }

        /** The recorder is intentionally stopped while native, Gemini, or Edge TTS is audible. */
        val isPausedForSpeech: Boolean
            get() = instance?.pausedForSpeech == true

        /** Temporarily release AudioRecord without stopping the foreground service. */
        fun setCaptureActive(active: Boolean, released: () -> Unit = {}) {
            val service = instance
            if (active) MicrophoneOwnership.beginConversation() else MicrophoneOwnership.endConversation()
            if (service == null) released() else service.setCaptureLease(active, released)
        }
        /** A detached Activity only releases its own, unchanged lease after its
         * audio workers close. It never shuts down the application-context FGS. */
        fun detachedClientCleanup(): () -> Unit {
            val service = instance
            val revision = service?.captureRevision
            return {
                if (service != null && instance === service && service.captureRevision == revision && !service.handoffPending)
                    setCaptureActive(false)
            }
        }
        val nativeHandoff: Boolean get() = instance?.handoffPending == true
        fun consumeHandoff() {
            instance?.let {
                debugWakeTrace("CLEANUP", wakeSeq.get(), "reason=handoff-consumed")
                it.handoffPending = false
                clearPendingWake()
                it.releaseNativeSpeechPower()
            } ?: clearPendingWake()
        }

        /** Called only after STT has terminated (or failed before starting), never when
         * the recognizer is merely being handed the microphone. */
        fun nativeSpeechFinished() {
            consumeHandoff()
            instance?.armConversationRecoveryWatchdog()
        }

        /** The native recognizer confirmed mic-open; the direct wake path needs no JS ack. */
        fun nativeSpeechStarted() { instance?.releaseNativeSpeechPower() }

        fun pauseForSpeech(afterAudioRecordReleased: () -> Unit = {}) {
            val service = instance
            if (service == null) {
                afterAudioRecordReleased()
                return
            }
            service.speechActive = true
            service.pauseForSpeechInternal(afterAudioRecordReleased)
        }

        /** Resume only an existing service; user-disabled wake word is never restarted here. */
        fun resumeAfterSpeech() {
            instance?.let { service ->
                service.speechActive = false
                service.scheduleSpeechRearm()
            }
        }

        /** The reason the LAST start attempt failed, if any — read after the service
         *  has already torn itself down (stopSelf() clears [instance] via onDestroy,
         *  so this can't live on the instance either). Cleared at the start of every
         *  fresh attempt so a stale reason from a previous failure can't linger. */
        @Volatile
        var lastError: String? = null

        /** Monotonic wake-detection counter. JS polls it (plugin:phone|poll_wake_word)
         *  and reacts whenever it grows. This replaces the Tauri event/Channel bridge
         *  for delivering detections — that bridge drops callbacks on this device during
         *  the WebView's startup reloads, so `trigger("wake-detected")` never reached the
         *  live page. The plain request/response poll path is reliable (getDeviceStats
         *  polls it every second without loss). Survives engine stop/start (companion). */
        val wakeSeq = java.util.concurrent.atomic.AtomicInteger(0)

        /** Detection [seq]'s clip — the wake plus the command after it — as a base64 WAV,
         *  for wakeword.ts to transcribe. [speech] is false when nothing past the wake word
         *  sounded like speech. In memory only; handed out once, or replaced by the next. */
        class PreRoll(val seq: Int, val wavBase64: String, val speech: Boolean)

        private var lastPreRoll: PreRoll? = null

        @Synchronized
        private fun offerPreRoll(p: PreRoll) {
            lastPreRoll = p
            debugWakeTrace("PREROLL_OFFER", p.seq, "chars=${p.wavBase64.length} speech=${p.speech}")
            emitDiagnostic("PREROLL_READY", p.seq, if (p.wavBase64.isNotEmpty()) "success" else "empty", if (p.wavBase64.isEmpty()) "clip_missing" else "none", encodedLength = p.wavBase64.length)
            debugWakeToast("[WAKE PROBE] PREROLL_OFFER trace=${p.seq} chars=${p.wavBase64.length}")
        }

        /** Read the active turn's clip without consuming it; repeated polls are identical.
         *  Only a matching TURN_COMPLETE, stop, or service destruction releases the clip. */
        @Synchronized
        fun takePreRoll(seq: Int): PreRoll? =
            lastPreRoll?.takeIf { it.seq == seq && instance?.isWakeTurnActive(seq) == true }

        @Synchronized
        fun acknowledgeClip(seq: Int): Boolean =
            instance?.acknowledgeClip(seq) == true

        @Synchronized
        fun completeWakeTurn(seq: Int, outcome: String, deferRearm: Boolean): Boolean =
            instance?.completeWakeTurn(seq, outcome, deferRearm) == true

        /** One-shot: fired from onStartCommand once we KNOW whether listening
         *  actually started. PhonePlugin sets this instead of blocking its own
         *  thread waiting for the service — Service lifecycle callbacks (onCreate/
         *  onStartCommand) run on the main thread, and an earlier version of this
         *  code polled with Thread.sleep() from the plugin command handler, which
         *  (if that handler also runs on the main thread) deadlocks: the service
         *  can never call onCreate() while the main thread is busy sleeping waiting
         *  for onCreate() to have already run. Confirmed live — wake word silently
         *  failed 100% of the time until this was made non-blocking. */
        @Volatile
        var onStartResult: ((Boolean, String?) -> Unit)? = null

        /** Start (or no-op if already running) the wake-word foreground service. */
        private fun enabled(context: Context): Boolean = context.getSharedPreferences(LIFECYCLE_PREFS, Context.MODE_PRIVATE).getBoolean(ENABLED, false)
        private fun setEnabled(context: Context, value: Boolean): Boolean = try {
            context.getSharedPreferences(LIFECYCLE_PREFS, Context.MODE_PRIVATE).edit().putBoolean(ENABLED, value).commit()
        } catch (error: RuntimeException) {
            android.util.Log.w(TAG, "Could not persist wake service choice", error)
            false
        }

        fun launch(context: Context) {
            check(setEnabled(context, true)) { "Could not persist wake service choice" }
            val intent = Intent(context, WakeWordService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun shutdown(context: Context) {
            setEnabled(context, false)
            context.stopService(Intent(context, WakeWordService::class.java))
        }


    }

    // Event-only CPU lease. No continuously renewed/minutes-long application lock.
    // AudioRecord owns blocking reads while idle; device/OEM suspend behavior still
    // needs screen-off verification and cannot be bypassed with foreground priority.
    private val detectionWakeLock by lazy {
        (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager)
            .newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "$packageName:wake-entry")
            .apply { setReferenceCounted(false) }
    }
    private fun acquireDetectionPower() {
        try { if (!detectionWakeLock.isHeld) detectionWakeLock.acquire(10_000L) }
        catch (error: RuntimeException) { android.util.Log.w(TAG, "Wake entry CPU lease unavailable", error) }
    }
    private fun releaseDetectionPower() {
        try { if (detectionWakeLock.isHeld) detectionWakeLock.release() }
        catch (_: RuntimeException) { }
    }

    // CPU lease while the user-enabled AudioRecord listener is genuinely active.
    // Every stop, mic handoff, startup failure and service destruction releases it.
    private val listeningWakeLock by lazy {
        (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager)
            .newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "$packageName:wake-listening")
            .apply { setReferenceCounted(false) }
    }
    private fun acquireListeningPower() {
        try {
            if (enabled(this) && !isStoppedByUser && !pausedForSpeech && !listeningWakeLock.isHeld)
                listeningWakeLock.acquire()
        } catch (error: RuntimeException) {
            android.util.Log.w(TAG, "Wake listener CPU lease unavailable", error)
        }
    }
    private fun releaseListeningPower() {
        try { if (listeningWakeLock.isHeld) listeningWakeLock.release() }
        catch (_: RuntimeException) { }
    }

    // Bounded (≤10 s, never renewed) CPU lease for the native wake→STT window only.
    private val nativeSpeechWakeLock by lazy {
        (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager)
            .newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "$packageName:wake-native-stt")
            .apply { setReferenceCounted(false) }
    }
    private fun acquireNativeSpeechPower() {
        try { if (!nativeSpeechWakeLock.isHeld) nativeSpeechWakeLock.acquire(10_000L) }
        catch (error: RuntimeException) { android.util.Log.w(TAG, "Native STT CPU lease unavailable", error) }
    }
    private fun releaseNativeSpeechPower() {
        try { if (nativeSpeechWakeLock.isHeld) nativeSpeechWakeLock.release() }
        catch (_: RuntimeException) { }
    }

    private var captureRevision = 0L
    @Volatile private var captureActive = false
    @Volatile private var speechActive = false
    private var handoffPending = false
    private var releasing: WakeWordManager? = null
    private var conversationWatchdogGeneration = 0L
    private var conversationWatchdog: Runnable? = null

    /** STT completion starts an independent 10 s fallback; it does not depend on the
     * handoffPending flag, which is deliberately cleared as soon as PhonePlugin consumes it. */
    private fun armConversationRecoveryWatchdog() {
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            recycleHandler.post { armConversationRecoveryWatchdog() }
            return
        }
        cancelConversationRecoveryWatchdog()
        val generation = conversationWatchdogGeneration
        val watchdog = Runnable {
            if (generation != conversationWatchdogGeneration || instance !== this ||
                (!captureActive && !MicrophoneOwnership.dormant())) return@Runnable
            emitDiagnostic("WATCHDOG_FIRED", activeWakeTurnSeq, "timeout", "watchdog_timeout")
            captureActive = false
            handoffPending = false
            captureRevision++
            clearPendingWake()
            releaseNativeSpeechPower()
            // STT has finished before this watchdog is armed. Clear only conversation
            // and a stale native-STT token; never steal another owner's wake lease.
            MicrophoneOwnership.recoverConversation()
            conversationWatchdog = null
            resumeAfterSpeechInternal()
        }
        conversationWatchdog = watchdog
        recycleHandler.postDelayed(watchdog, 10_000L)
    }

    private fun cancelConversationRecoveryWatchdog() {
        conversationWatchdogGeneration++
        conversationWatchdog?.let(recycleHandler::removeCallbacks)
        conversationWatchdog = null
    }

    private val captureLeaseTimeout = Runnable {
        val seq = activeWakeTurnSeq
        if (seq > 0 && wakeTurnState.isActive(seq)) {
            // Bounded turn cleanup if the WebView never sends TURN_COMPLETE. Never steal
            // an actually-owned conversation microphone; its lease release remains the gate.
            completeWakeTurn(seq, "timeout", deferRearm = MicrophoneOwnership.busy() || speechActive)
        } else if (captureActive && !MicrophoneOwnership.busy() && !speechActive) {
            // Also bound a completed turn whose JS conversation lease was abandoned.
            // Never steal an active mic or TTS lease; those owners must release explicitly.
            MicrophoneOwnership.endConversation()
            setCaptureLease(false)
        }
    }

    private fun isWakeTurnActive(seq: Int): Boolean =
        instance === this && activeWakeTurnSeq == seq && wakeTurnState.isActive(seq) && !isStoppedByUser

    private fun acknowledgeClip(seq: Int): Boolean =
        isWakeTurnActive(seq) && wakeTurnState.acknowledgeReceipt(seq, lastPreRoll?.seq == seq)

    private fun completeWakeTurn(seq: Int, outcome: String, deferRearm: Boolean): Boolean {
        if (!isWakeTurnActive(seq) || !wakeTurnState.complete(seq, deferRearm && !isStoppedByUser)) return false
        android.util.Log.i(TAG, "wake turn terminal seq=$seq outcome=$outcome")
        recycleHandler.removeCallbacks(captureLeaseTimeout)
        if (activeWakeCaptureId == "wake-audio-$seq") {
            activeWakeCaptureId = null
            wakeCommandCapture?.cancel("wake-audio-$seq")
            wakeCommandCapture = null
        }
        if (lastPreRoll?.seq == seq) lastPreRoll = null
        if (pendingWakeSeq.get() == seq) pendingWakeSeq.compareAndSet(seq, 0)
        handoffPending = false
        releaseNativeSpeechPower()
        if (isStoppedByUser || !deferRearm) {
            MicrophoneOwnership.endConversation()
            setCaptureLease(false)
        } else {
            // JS has handed command delivery to the conversation/TTS path. Keep the
            // existing native capture lease; its explicit release owns the later rearm.
            captureActive = true
        }
        return true
    }

    private fun setCaptureLease(active: Boolean, released: () -> Unit = {}) {
        captureRevision++
        captureActive = active
        recycleHandler.removeCallbacks(captureLeaseTimeout)
        if (active) {
            cancelConversationRecoveryWatchdog()
            pauseForSpeechInternal(released)
            recycleHandler.postDelayed(captureLeaseTimeout, 45_000L)
        } else {
            cancelConversationRecoveryWatchdog()
            if (activeWakeTurnSeq > 0 && wakeTurnState.isActive(activeWakeTurnSeq)) {
                // A lease may be released before JavaScript settles STT/chat. Keep wake
                // dormant until its matching terminal ACK or native timeout.
                released()
                return
            }
            if (activeWakeTurnSeq > 0) {
                val ownsRearm = wakeTurnState.claimRearm(activeWakeTurnSeq) ||
                    wakeTurnState.releaseDeferredLease(activeWakeTurnSeq)
                if (!ownsRearm) {
                    released()
                    return
                }
            }
            handoffPending = false
            clearPendingWake()
            releaseNativeSpeechPower()
            // Do not bypass the HAL settle window: JS releases this lease after the
            // native TTS completion callback, and can race the already scheduled re-arm.
            scheduleSpeechRearm()
            released()
        }
    }

    @Volatile private var pausedForSpeech = false
    private val recycleHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val rearmAudioWorker = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val audioLifecycleFence = AudioLifecycleFence()
    private var rearmJob: Job? = null
    @Volatile private var rearmGeneration = 0
    @Volatile private var manager: WakeWordManager? = null
    @Volatile private var wakeCommandCapture: NativeAudioCapture? = null
    @Volatile private var activeWakeCaptureId: String? = null
    private val wakeTurnState = WakeTurnState()
    @Volatile private var activeWakeTurnSeq = 0
    private val recycleRunnable = Runnable { recycleEngine() }
    private val rearmRunnable = Runnable { resumeAfterSpeechInternal() }
    private val rearmReadinessWatchdog = Runnable {
        try {
            if (instance === this && !pausedForSpeech && !isStoppedByUser && manager != null && manager?.isListening != true) {
                throw java.util.concurrent.TimeoutException("AudioRecord did not reach RECORDSTATE_RECORDING")
            }
        } catch (failure: Throwable) {
            reportRearmException(failure)
        }
    }
    private fun watchManagerReadiness() {
        recycleHandler.removeCallbacks(rearmReadinessWatchdog)
        recycleHandler.postDelayed(rearmReadinessWatchdog, 10_000L)
    }
    private fun scheduleSpeechRearm() {
        recycleHandler.removeCallbacks(rearmRunnable)
        recycleHandler.removeCallbacks(rearmReadinessWatchdog)
        rearmJob?.cancel()
        val generation = ++rearmGeneration
        emitDiagnostic("REARM_REQUESTED", wakeSeq.get())
        debugWakeTrace("REARM_SCHEDULED", wakeSeq.get(), "delayMs=300 generation=$generation")
        rearmJob = rearmAudioWorker.launch {
            delay(300L)
            try {
                if (generation != rearmGeneration || captureActive || speechActive || MicrophoneOwnership.dormant() ||
                    !pausedForSpeech || isStoppedByUser || instance !== this@WakeWordService) {
                    debugWakeTrace("REARM_SKIPPED", wakeSeq.get(), "reason=guard generation=$generation")
                    emitDiagnostic("REARM_SKIPPED", wakeSeq.get(), "skipped", "rearm_guard")
                    return@launch
                }
                val old = manager
                manager = null
                if (old != null) {
                    old.release()
                    // Bounded observation only: the lease stays busy until AudioRecord's
                    // reader-finally releases it, so the acquisition below cannot collide.
                    old.awaitReleasedBounded(200L)
                }
                if (generation != rearmGeneration || isStoppedByUser || instance !== this@WakeWordService) {
                    debugWakeTrace("REARM_SKIPPED", wakeSeq.get(), "reason=state-changed generation=$generation")
                    emitDiagnostic("REARM_SKIPPED", wakeSeq.get(), "skipped", "state_changed")
                    return@launch
                }
                if (MicrophoneOwnership.busy()) {
                    debugWakeTrace("REARM_SKIPPED", wakeSeq.get(), "reason=microphone-busy retryMs=100")
                    emitDiagnostic("REARM_SKIPPED", wakeSeq.get(), "skipped", "microphone_busy")
                    delay(100L)
                    if (generation == rearmGeneration) recycleHandler.post { scheduleSpeechRearm() }
                    return@launch
                }
                pausedForSpeech = false
                acquireListeningPower()
                val resumed = newManager(verifyStartupAudio = true)
                manager = resumed
                scheduleRecycle()
                recycleHandler.post { if (generation == rearmGeneration) watchManagerReadiness() }
                var started = false
                if (!audioLifecycleFence.runIfOpen { started = resumed.start() }) {
                    debugWakeTrace("REARM_SKIPPED", wakeSeq.get(), "reason=audio-lifecycle-fence")
                    emitDiagnostic("REARM_SKIPPED", wakeSeq.get(), "skipped", "audio_lifecycle_fence")
                    return@launch
                }
                if (!started) throw IllegalStateException(resumed.lastError ?: "Wake manager did not start")
                val traceSeq = wakeSeq.get()
                debugWakeTrace("REARM_EXECUTED", traceSeq, "generation=$generation")
                emitDiagnostic("REARM_EXECUTED", traceSeq)
                emitDiagnostic("WAKE_STANDBY_RESTORED", traceSeq)
                wakeTraceStarted.remove(traceSeq)
                recycleHandler.post {
                    if (manager === resumed && generation == rearmGeneration && instance === this@WakeWordService) lastError = null
                }
            } catch (failure: Throwable) {
                debugWakeTrace("REARM_SKIPPED", wakeSeq.get(), "reason=exception type=${failure.javaClass.simpleName}")
                emitDiagnostic("REARM_ERROR", wakeSeq.get(), "error", "rearm_error")
                recycleHandler.post { if (generation == rearmGeneration) reportRearmException(failure) }
            }
        }
    }
    private fun reportRearmException(
        failure: Throwable,
        exceptionName: String = failure.javaClass.simpleName,
    ) {
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            recycleHandler.post { reportRearmException(failure, exceptionName) }
            return
        }
        android.util.Log.e(TAG, "wake microphone re-arm failed", failure)
        recycleHandler.removeCallbacks(rearmReadinessWatchdog)
        val stale = manager
        manager = null
        releaseListeningPower()
        try { stale?.release() } catch (cleanup: Throwable) {
            android.util.Log.e(TAG, "failed to release stale wake manager", cleanup)
        }
        pausedForSpeech = false
        if (instance === this && !isStoppedByUser) {
            try { scheduleRecovery() } catch (scheduleFailure: Throwable) {
                android.util.Log.e(TAG, "failed to schedule wake recovery", scheduleFailure)
            }
        }
    }
    private var recoveryAttempt = 0
    private val recoveryRunnable = Runnable { recoverMicrophone() }

    /** Bounded recovery inside an already authorized microphone FGS, never a boot alarm. */
    private fun scheduleRecovery() {
        recycleHandler.removeCallbacks(recoveryRunnable)
        if (pausedForSpeech || isStoppedByUser || !enabled(this) || instance !== this) {
            releaseListeningPower()
            return
        }
        releaseListeningPower()
        // Keep recovering while the user-enabled listener remains authorized. Capped
        // exponential backoff avoids hot retries without silently ending the loop.
        val delay = (1_000L shl recoveryAttempt.coerceAtMost(5)).coerceAtMost(30_000L)
        recoveryAttempt = (recoveryAttempt + 1).coerceAtMost(5)
        recycleHandler.postDelayed(recoveryRunnable, delay)
    }

    private fun recoverMicrophone() {
        val current = manager
        if (current?.hasActiveJob == true || pausedForSpeech || isStoppedByUser || !enabled(this)) return
        if (current != null) {
            android.util.Log.w(TAG, "RECOVERY: replacing stale completed manager job")
            current.release()
            manager = null
        }
        acquireListeningPower()
        val candidate = newManager()
        if (candidate.start()) {
            manager = candidate
            lastError = null
            recoveryAttempt = 0
            scheduleRecycle()
            watchManagerReadiness()
        } else {
            lastError = candidate.lastError
            candidate.release()
            scheduleRecovery()
        }
    }

    private fun publishWakeEntry() {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val launch = AssistInbox.wakeLaunchIntent(this) ?: return
            val entry = PendingIntent.getActivity(this, WAKE_NOTIF_ID, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val builder = NotificationCompat.Builder(this, WAKE_CHANNEL_ID)
                .setSmallIcon(applicationInfo.icon)
                .setContentTitle("نکس آمادهٔ شنیدن است")
                .setContentText("برای ادامهٔ مکالمه لمس کنید؛ قفل امن دستگاه دور زده نمی‌شود.")
                .setContentIntent(entry)
                .addAction(0, "باز کردن مکالمه", entry)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .setTimeoutAfter(20_000L)
            // Android/Play restrict FSI to permitted use cases. No call-category spoofing,
            // no automatic settings launch, and no assumption that importance grants it.
            val allowed = Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent()
            if (allowed) builder.setFullScreenIntent(entry, true)
            nm.notify(WAKE_NOTIF_ID, builder.build())
        } catch (error: RuntimeException) {
            android.util.Log.w(TAG, "Wake entry notification unavailable", error)
        }
    }

    private var acknowledgement: WakeAcknowledgement? = null
    // Wake-word detection never starts a second recognizer from the Service. The live
    // WebView routes the handoff through PhonePlugin.nativeSpeech after this mic is idle.

    override fun onCreate() {
        super.onCreate()
        instance = this
        createChannel()
        acknowledgement = WakeAcknowledgement(applicationContext, R.raw.janam)
    }

    /** Start a consent-gated, text-free Edge websocket handshake while the user speaks. */
    private fun prewarmEdgeTtsForWake() {
        Thread({
            val granted = try {
                SecureSecretStore(applicationContext).get(EDGE_TTS_CONSENT) == EDGE_TTS_CONSENT_VERSION
            } catch (error: Exception) {
                android.util.Log.i(TAG, "EDGE_PREWARM_SKIPPED: consent unavailable (${error.javaClass.simpleName})")
                false
            }
            if (!granted) {
                android.util.Log.i(TAG, "EDGE_PREWARM_SKIPPED: consent not granted")
                return@Thread
            }
            EdgeTtsWebSocket.prewarm("fa-IR-DilaraNeural") {
                instance === this && !isStoppedByUser && try {
                    SecureSecretStore(applicationContext).get(EDGE_TTS_CONSENT) == EDGE_TTS_CONSENT_VERSION
                } catch (_: Exception) { false }
            }
        }, "nex-edge-prewarm").apply { isDaemon = true }.start()
    }

    private var engineGeneration = 0
    private fun newManager(verifyStartupAudio: Boolean = false): WakeWordManager {
        val generation = ++engineGeneration
        return WakeWordManager(
            applicationContext,
            onReady = { _ ->
                try {
                    if (instance === this && generation == engineGeneration && !pausedForSpeech && !isStoppedByUser) {
                        acquireListeningPower()
                        recycleHandler.removeCallbacks(rearmReadinessWatchdog)
                        lastError = null
                        onStartResult?.also { callback -> onStartResult = null; callback(true, null) }
                    }
                } catch (failure: Throwable) {
                    reportRearmException(failure)
                }
            },
            onAudioStage = { stage -> android.util.Log.d(TAG, "wake audio stage=$stage") },
            engineFactory = wakeEngineFactory,
            onFailure = { reason ->
                if (instance === this && generation == engineGeneration && !pausedForSpeech) {
                    lastError = reason
                    if (reason.startsWith("REARM_EX:")) {
                        val exceptionType = reason.substringAfter(':').substringBefore(':')
                        reportRearmException(IllegalStateException(reason), exceptionType)
                    } else {
                        onStartResult?.also { callback -> onStartResult = null; callback(false, reason) }
                        releaseListeningPower()
                        manager?.release()
                        manager = null
                        clearPendingWake() // discard an interrupted capture, never deliver it as a command
                        releaseDetectionPower()
                        // Permission loss / bounded retry exhaustion is terminal; don't spin.
                        stopSelf()
                    }
                }
            },
            acknowledging = { acknowledgement?.playing == true },
            verifyStartupAudio = verifyStartupAudio,
            onDetected = { _, preRoll ->
                // The wake manager has released its reader. Transfer the recent real PCM
                // into a request-scoped command recorder before playing the local cue.
                // The new owner is the only AudioRecord; no recognizer service is started.
                // Manager has already released AudioRecord. Latch DORMANT before any
                // acknowledgement, UI callback, notification or TTS can race a restart.
                MicrophoneOwnership.beginConversation()
                setCaptureLease(true)
                // pauseForSpeechInternal releases old event locks; acquire this wake's
                // bounded CPU lease AFTER that pause so screen-off janam can run.
                acquireDetectionPower()
                // Keep the CPU up briefly across janam and direct native STT startup. The
                // recognizer opens in PhonePlugin on the main looper without a JS round trip.
                acquireNativeSpeechPower()
                val seq = wakeSeq.incrementAndGet()
                activeWakeTurnSeq = seq
                wakeTurnState.begin(seq)
                wakeTraceStarted[seq] = android.os.SystemClock.elapsedRealtime()
                debugWakeTrace("DETECTED", seq)
                emitDiagnostic("WAKE_DETECTED", seq)
                debugWakeToast("[WAKE PROBE] DETECTED trace=$seq")
                handoffPending = true
                pendingWakeSeq.set(seq)
                val captureId = "wake-audio-$seq"
                activeWakeCaptureId = captureId
                val commandCapture = NativeAudioCapture(
                    onFinished = { id, error, hasSpeech, wav ->
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            if (activeWakeCaptureId == id) {
                                debugWakeTrace("CAPTURE_END", seq, "bytes=${wav?.size ?: 0}")
                                emitDiagnostic("CAPTURE_END", seq, if (wav != null) "success" else "error", if (error.isNotEmpty()) "capture_failed" else "none", bytes = wav?.size ?: 0)
                                debugWakeToast("[WAKE PROBE] CAPTURE_END trace=$seq bytes=${wav?.size ?: 0}")
                                if (wav != null) {
                                    offerPreRoll(PreRoll(seq, android.util.Base64.encodeToString(wav, android.util.Base64.NO_WRAP), hasSpeech))
                                } else {
                                    offerPreRoll(PreRoll(seq, "", false))
                                }
                                activeWakeCaptureId = null
                                wakeCommandCapture = null
                                releaseNativeSpeechPower()
                                if (error.isNotEmpty()) android.util.Log.w(TAG, "wake PCM capture failed: $error")
                            }
                        }
                    },
                    isMasked = { acknowledgement?.playing == true },
                )
                wakeCommandCapture = commandCapture
                try {
                    commandCapture.start(captureId, preRoll)
                    emitDiagnostic("CAPTURE_START", seq)
                } catch (error: Exception) {
                    android.util.Log.e(TAG, "Could not start independent wake AudioRecord", error)
                    activeWakeCaptureId = null
                    wakeCommandCapture = null
                    offerPreRoll(PreRoll(seq, "", false))
                    releaseNativeSpeechPower()
                }
                val announce: (Boolean) -> Unit = { _ ->
                    if (instance === this && captureActive && !isStoppedByUser) {
                        // The callback only publishes the durable wake sequence. AudioRecord
                        // is already capturing; JavaScript transcribes that PCM with the selected
                        // cloud/offline engine. No RecognitionService or SpeechRecognizer call.
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            if (instance === this && captureActive && !isStoppedByUser) {
                                acknowledgement?.silence()
                                prewarmEdgeTtsForWake()
                                publishWakeEntry()
                                AssistInbox.surfaceForWake(applicationContext)
                                onDetected?.invoke()
                                releaseDetectionPower()
                            }
                        }
                    }
                }
                recycleHandler.postAtFrontOfQueue {
                    if (instance === this && captureActive && !isStoppedByUser) {
                        val chime = acknowledgement
                        if (chime == null) announce(false)
                        else if (!chime.play(announce))
                            android.util.Log.w(TAG, "Local janam unavailable; handoff continues without synthetic fallback")
                    }
                }
            },
            // Arrives once the command after its detection has ended (or the engine stops), for
            // the wake that detection counted — one detection at a time, both on the main thread.
            onClip = { audio, speech ->
                releaseDetectionPower()
                offerPreRoll(
                    PreRoll(
                        wakeSeq.get(),
                        android.util.Base64.encodeToString(pcm16Wav(audio, 16_000), android.util.Base64.NO_WRAP),
                        speech,
                    ),
                )
            },
        )
    }

    private fun scheduleRecycle() {
        recycleHandler.removeCallbacks(recycleRunnable)
        recycleHandler.postDelayed(recycleRunnable, RECYCLE_INTERVAL_MS)
    }

    private fun pauseForSpeechInternal(released: () -> Unit = {}) {
        if (pausedForSpeech) {
            val old = releasing
            if (old == null) released() else old.awaitReleased(released)
            return
        }
        pausedForSpeech = true
        engineGeneration++ // ignore any readiness/failure callback queued by the old recorder
        recycleHandler.removeCallbacks(rearmReadinessWatchdog)
        releaseDetectionPower()
        releaseListeningPower()
        recycleHandler.removeCallbacks(recycleRunnable)
        recycleHandler.removeCallbacks(recoveryRunnable)
        val old = manager
        manager = null
        releasing = old
        old?.release()
        if (old == null) released() else old.awaitReleased {
            if (releasing === old) releasing = null
            released()
        }
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification(paused = true))
        } catch (_: Throwable) { }
    }

    private fun resumeAfterSpeechInternal() {
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            recycleHandler.post { resumeAfterSpeechInternal() }
            return
        }
        if (captureActive || speechActive || MicrophoneOwnership.dormant() || !pausedForSpeech || isStoppedByUser || instance !== this) return
        scheduleSpeechRearm()
    }

    /** Proactive self-heal: tear down and recreate the engine on a fixed cadence
     *  (see RECYCLE_INTERVAL_MS) so a silent engine stall can't outlive a few
     *  minutes. Never mid-command: that waits a few seconds and tries again. */
    private fun recycleEngine() {
        if (manager == null) return // already torn down (stopping) — nothing to do
        if (manager?.capturing == true) {
            recycleHandler.postDelayed(recycleRunnable, 5_000L)
            return
        }
        android.util.Log.i(TAG, "watchdog: proactive engine recycle (every ${RECYCLE_INTERVAL_MS / 60000}min)")
        manager?.release()
        manager = null
        val mgr = newManager()
        val ok = mgr.start()
        if (ok) {
            manager = mgr
            android.util.Log.i(TAG, "watchdog: recycle started; awaiting recording readiness")
            scheduleRecycle()
            watchManagerReadiness()
        } else {
            // Couldn't restart — don't sit around as a dead foreground service;
            // stopSelf() flips isListening to false so the JS poll's own self-heal
            // (which starts a brand-new service) takes over from here.
            lastError = mgr.lastError
            android.util.Log.w(TAG, "watchdog: recycle failed (reason=${mgr.lastError}) → stopSelf")
            mgr.release()
            scheduleRecovery()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        android.util.Log.i(TAG, "onStartCommand action=${intent?.action} managerNull=${manager == null}")
        if (intent?.action == ACTION_STOP) {
            android.util.Log.i(TAG, "ACTION_STOP → stopSelf")
            stopByUser()
            setEnabled(this, false)
            stopSelf()
            return START_NOT_STICKY
        }
        if (!enabled(this) || isStoppedByUser) {
            releaseListeningPower()
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (pausedForSpeech) {
            onStartResult?.also { callback ->
                onStartResult = null
                callback(true, null)
            }
            return START_STICKY
        }
        try {
            startForegroundCompat()
        } catch (error: RuntimeException) {
            val reason = "Microphone foreground service could not start: ${error.message ?: error.javaClass.simpleName}"
            lastError = reason
            android.util.Log.e(TAG, reason, error)
            onStartResult?.also { callback ->
                onStartResult = null
                callback(false, reason)
            }
            releaseListeningPower()
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (!pausedForSpeech) acquireListeningPower()
        if (manager == null) {
            lastError = null
            val mgr = newManager()
            val ok = mgr.start()
            android.util.Log.i(TAG, "manager.start() → $ok lastError=${mgr.lastError}")
            if (ok) {
                manager = mgr
                scheduleRecycle()
                watchManagerReadiness()
                // onReady reports actual AudioRecord startup asynchronously.
                // Keep the callback until then; do not resolve true for a model load.
                if (mgr.isListening) onStartResult?.also { callback -> onStartResult = null; callback(true, null) }
            } else {
                // Couldn't actually start listening (bad asset, engine failure, or a
                // genuine mic problem) — don't sit around as a foreground service for
                // nothing; let the caller's own retry logic (wakeword.ts) handle it.
                lastError = mgr.lastError
                val cb = onStartResult
                onStartResult = null
                cb?.invoke(false, mgr.lastError)
                android.util.Log.w(TAG, "start failed → stopSelf (reason=${mgr.lastError})")
                mgr.release()
                releaseListeningPower()
                stopSelf()
            }
        } else {
            val ready = manager?.isListening == true
            val reason = if (ready) null else currentError
                ?: "Microphone is still opening or recovering."
            android.util.Log.i(TAG, "manager already present → callback($ready)")
            val cb = onStartResult
            onStartResult = null
            cb?.invoke(ready, reason)
        }
        // A system restart may restore an already user-enabled service. Android can
        // still reject microphone/FGS access: the guarded start above stops without
        // a restart loop. Force-stop, permission revocation and OEM kills are not bypassed.
        // Once the microphone foreground-service start was authorized, ask Android to
        // recreate this service after process reclaim. onStartCommand revalidates the
        // persisted user opt-in and foreground-service permission before reopening audio.
        // Explicit user stop and startup failure still call stopSelf()/return NOT_STICKY above.
        return START_STICKY
    }

    private fun startForegroundCompat() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun buildNotification(paused: Boolean = pausedForSpeech): Notification {
        val stopIntent = Intent(this, WakeWordService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this, 0, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val contentPending = launch?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle(if (captureActive) "NEX voice conversation" else if (paused) "NEX is speaking" else if (pendingWakeSeq.get() != 0) "NEX is opening voice input" else "NEX is listening")
            .setContentText(if (captureActive) "Microphone owned by your live call — tap Stop to stop wake listening" else if (paused) "Microphone paused during speech — tap Stop to turn wake word off" else "Say “Hey Nex” any time — tap Stop to turn this off")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .apply { if (contentPending != null) setContentIntent(contentPending) }
            .addAction(0, "Stop", stopPending)
            .build()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Wake word listening",
                NotificationManager.IMPORTANCE_LOW,
            ).apply { description = "Shown while NEX is listening for \"Hey Nex\"." }
            channel.setSound(null, null)
            nm.createNotificationChannel(channel)
            val wakeChannel = NotificationChannel(WAKE_CHANNEL_ID, "NEX wake entry", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "User-enabled wake entry; full screen only when Android permits it."
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                setSound(null, null)
            }
            nm.createNotificationChannel(wakeChannel)
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // stopWithTask=false + START_STICKY keep this service independent of Recents.
        // Recents removal must not stop a healthy recorder, or steal the active
        // conversation mic. Recover a missing engine inside this authorized FGS.
        if (enabled(this) && !isStoppedByUser && !pausedForSpeech) {
            try { startForegroundCompat() }
            catch (error: RuntimeException) {
                lastError = "Wake foreground service unavailable: ${error.message}"
                releaseListeningPower()
                stopSelf()
                super.onTaskRemoved(rootIntent)
                return
            }
            if (manager?.hasActiveJob != true) {
                manager?.release()
                manager = null
                recoveryAttempt = 0
                scheduleRecovery()
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        android.util.Log.i(TAG, "onDestroy")
        audioLifecycleFence.close()
        rearmGeneration++
        rearmJob?.cancel()
        rearmAudioWorker.cancel()
        engineGeneration++
        recycleHandler.removeCallbacks(recycleRunnable)
        recycleHandler.removeCallbacks(recoveryRunnable)
        recycleHandler.removeCallbacks(captureLeaseTimeout)
        cancelConversationRecoveryWatchdog()
        recycleHandler.removeCallbacks(rearmRunnable)
        recycleHandler.removeCallbacks(rearmReadinessWatchdog)
        try { (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(WAKE_NOTIF_ID) } catch (_: RuntimeException) { }
        releaseDetectionPower()
        releaseListeningPower()
        releaseNativeSpeechPower()
        acknowledgement?.release()
        acknowledgement = null
        activeWakeCaptureId?.let { id -> try { wakeCommandCapture?.cancel(id) } catch (_: Throwable) {} }
        activeWakeCaptureId = null
        wakeCommandCapture = null
        activeWakeTurnSeq = 0
        wakeTurnState.clear()
        manager?.release()
        manager = null
        clearPendingWake() // release() can flush a final pre-roll; never replay it after shutdown
        pausedForSpeech = false
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
