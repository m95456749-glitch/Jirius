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
class WakeWordService : Service() {

    companion object {
        private const val TAG = "JarvisWW"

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
        /** Current Tauri host Activity for OEMs that only grant SpeechRecognizer mic
         * priority when created from a foreground UI context. Cleared on plugin destroy. */
        @Volatile private var recognizerActivity: android.app.Activity? = null
        fun bindRecognizerActivity(activity: android.app.Activity) {
            recognizerActivity = activity
        }
        fun clearRecognizerActivity(activity: android.app.Activity) {
            if (recognizerActivity === activity) recognizerActivity = null
        }
        private fun speechRecognizerContext(fallback: Context): Context {
            val activity = recognizerActivity
            return if (activity != null && !activity.isFinishing && !activity.isDestroyed) activity else fallback
        }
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
        /** Broadcast (package-scoped) telling JS's UI that the native recognizer started/ended. */
        const val ACTION_NATIVE_SPEECH = "com.jarvis.phone.WAKE_NATIVE_SPEECH"
        /** Optional UI-only observer, set by PhonePlugin while its WebView is alive. */
        @Volatile
        var onNativeSpeechPartial: ((JSObject) -> Unit)? = null
        @Volatile
        var onNativeSpeechEnd: ((JSObject) -> Unit)? = null
        @Volatile
        var onNativeSpeechReady: ((JSObject) -> Unit)? = null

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
        fun consumeHandoff() { instance?.handoffPending = false; clearPendingWake() }

        /** Service-owned native recognizer started right after «جانم», before any JS
         *  round-trip. JS reads this polled state (CLAUDE.md rule 4) and never starts a
         *  second recognizer for the same wake. */
        fun nativeSpeechState(): JSObject = instance?.nativeSpeechStateInternal() ?: JSObject().apply {
            put("ok", false)
            put("done", true)
            put("text", "")
            put("partial", "")
            put("error", "")
        }

        /** Stop/cancel the service-owned recognizer: the foreground fallback took over. */
        fun cancelNativeSpeech() { instance?.cancelNativeSpeechInternal() }

        /** True while a service-owned wake recognizer session exists. */
        fun hasServiceNativeSpeech(): Boolean = instance?.nativeSpeech != null

        /** Let JS's NativeMicRecorder attach to the recognizer the service already
         *  started, instead of opening a second microphone. Returns its polled state, or
         *  null when no service-owned session exists (ordinary foreground path). */
        fun adoptNativeSpeech(requestId: String, action: String): JSObject? =
            instance?.adoptNativeSpeechInternal(requestId, action)

        fun pauseForSpeech() {
            instance?.let { it.speechActive = true; it.pauseForSpeechInternal() }
        }

        /** Resume only an existing service; user-disabled wake word is never restarted here. */
        fun resumeAfterSpeech() {
            instance?.let { it.speechActive = false; it.resumeAfterSpeechInternal() }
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
        }

        /** Detection [seq]'s audio, handed out once (and only while [seq] is the latest). */
        @Synchronized
        fun takePreRoll(seq: Int): PreRoll? =
            lastPreRoll?.takeIf { it.seq == seq }?.also {
                lastPreRoll = null
                pendingWakeSeq.compareAndSet(seq, 0)
            }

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
    private var captureActive = false
    private var speechActive = false
    private var handoffPending = false
    private var releasing: WakeWordManager? = null
    private val captureLeaseTimeout = Runnable {
        // Expiry is crash recovery, not permission to steal an active ASR mic.
        if (handoffPending && !MicrophoneOwnership.busy() && !speechActive) {
            cancelNativeSpeechInternal()
            captureActive = false; handoffPending = false; clearPendingWake()
            MicrophoneOwnership.endConversation(); resumeAfterSpeechInternal()
        }
        // Once accepted, only an explicit conversation close releases DORMANT.
        // A throttled WebView timer during model/network work is not silence.
    }
    private fun setCaptureLease(active: Boolean, released: () -> Unit = {}) {
        captureRevision++
        captureActive = active
        recycleHandler.removeCallbacks(captureLeaseTimeout)
        if (active) {
            pauseForSpeechInternal(released)
            recycleHandler.postDelayed(captureLeaseTimeout, 45_000L)
        } else {
            if (handoffPending) cancelNativeSpeechInternal()
            handoffPending = false
            clearPendingWake()
            resumeAfterSpeechInternal()
            released()
        }
    }

    private var manager: WakeWordManager? = null
    @Volatile private var pausedForSpeech = false
    private val recycleHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val recycleRunnable = Runnable { recycleEngine() }
    private val rearmRunnable = Runnable { resumeAfterSpeechInternal() }
    private var recoveryAttempt = 0
    private val recoveryRunnable = Runnable { recoverMicrophone() }

    /** Bounded recovery inside an already authorized microphone FGS, never a boot alarm. */
    private fun scheduleRecovery() {
        recycleHandler.removeCallbacks(recoveryRunnable)
        if (pausedForSpeech || isStoppedByUser || !enabled(this) || instance !== this) return
        if (recoveryAttempt >= 5) { releaseDetectionPower(); stopSelf(); return }
        val delay = 1_000L shl recoveryAttempt++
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
        val candidate = newManager()
        if (candidate.start()) {
            manager = candidate
            lastError = null
            recoveryAttempt = 0
            scheduleRecycle()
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
    private var wakeAudioFocus: WakeAudioFocus? = null
    private var nativeSpeech: NativeSpeechSession? = null
    private var wakeNativeSeq = 0
    private var nativeSpeechClientId: String? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        createChannel()
        acknowledgement = WakeAcknowledgement(applicationContext, R.raw.janam)
        wakeAudioFocus = WakeAudioFocus(applicationContext)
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

    /**
     * Zero-touch chain after local «جانم»: start Android SpeechRecognizer in Kotlin,
     * without waiting for a UI/JS bridge round trip before capture begins.
     */
    private fun startWakeNativeSpeech(seq: Int, attempt: Int = 0) {
        // SpeechRecognizer.createSpeechRecognizer/startListening silently fail off the main
        // looper. Explicit Handler.post also protects future callers from an OEM callback thread.
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            android.os.Handler(android.os.Looper.getMainLooper()).post { startWakeNativeSpeech(seq, attempt) }
            return
        }
        // The wake recorder is still releasing its AudioRecord when janam finishes; never
        // start the recognizer against a lease that is still held (it would fail instantly).
        if (MicrophoneOwnership.busy() && attempt < 40) {
            if (attempt == 0) android.util.Log.i(TAG, "WAKE_STT_WAIT_BUSY seq=$seq")
            recycleHandler.postDelayed({ if (instance === this && captureActive && !isStoppedByUser) startWakeNativeSpeech(seq, attempt + 1) }, 50L)
            return
        }
        if (MicrophoneOwnership.busy()) {
            android.util.Log.w(TAG, "WAKE_STT_SKIPPED: microphone lease still held after retries")
            WakeDiagnostics.error(applicationContext, "BUSY")
            return
        }
        // A reply being spoken keeps the recognizer on the JS path (which stops TTS first),
        // so the mic never transcribes NEX's own voice.
        if (speechActive) {
            android.util.Log.i(TAG, "WAKE_STT_SKIPPED: speechActive")
            return
        }
        val recordGranted = androidx.core.content.ContextCompat.checkSelfPermission(
            applicationContext, android.Manifest.permission.RECORD_AUDIO,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        val available = android.speech.SpeechRecognizer.isRecognitionAvailable(applicationContext)
        // The zero-touch wake path already runs inside the user-enabled microphone FGS;
        // do not block it on secondary provider labels or Keystore reads.
        if (!WakeNativeSpeechPolicy.eligible(null, null, recordGranted, available)) {
            val reason = when {
                !recordGranted -> "PERMISSION"
                else -> "NO_RECOGNIZER"
            }
            android.util.Log.w(TAG, "WAKE_STT_SKIPPED: $reason (record=$recordGranted recognizer=$available)")
            WakeDiagnostics.error(applicationContext, reason)
            return
        }
        // Janam is finished; make sure its MediaPlayer holds neither audio nor focus before
        // the recognizer takes the microphone.
        acknowledgement?.silence()
        wakeAudioFocus?.release()
        val focus = wakeAudioFocus ?: run {
            android.util.Log.w(TAG, "WAKE_STT_SKIPPED: audio focus manager unavailable")
            WakeDiagnostics.error(applicationContext, "FOCUS")
            return
        }
        if (!focus.acquire { cancelNativeSpeechInternal() }) {
            if (attempt < 3) {
                recycleHandler.postDelayed({ if (instance === this && captureActive && !isStoppedByUser) startWakeNativeSpeech(seq, attempt + 1) }, 60L)
                return
            }
            android.util.Log.w(TAG, "WAKE_STT_SKIPPED: audio focus denied")
            WakeDiagnostics.error(applicationContext, "FOCUS")
            return
        }
        nativeSpeech?.destroy()
        wakeNativeSeq = seq
        // HyperOS/Android 14 may leave a SpeechRecognizer created from a Service context
        // in limbo until a foreground Activity claims audio. Prefer the live Activity;
        // retain application-context operation for a genuinely headless service.
        val recognizerContext = speechRecognizerContext(applicationContext)
        if (recognizerContext is android.app.Activity) WakeDiagnostics.activityRequest(applicationContext)
        else WakeDiagnostics.serviceRequest(applicationContext)
        val session = NativeSpeechSession(
            recognizerContext,
            onReady = { state ->
                try { onNativeSpeechReady?.invoke(state) } catch (_: RuntimeException) {}
                broadcastNativeSpeech(seq, state)
            },
            partial = { state ->
                if (nativeSpeechClientId != null) {
                    try { onNativeSpeechPartial?.invoke(state) } catch (_: RuntimeException) {}
                }
                broadcastNativeSpeech(seq, state)
            },
            onFinish = { state ->
                wakeAudioFocus?.release()
                releaseNativeSpeechPower()
                // The durable handoff stays until JS consumes it (attach, cancel, or lease
                // expiry): poll_wake_word must still report nativeHandoff so the finished
                // text is delivered, not the legacy clip path.
                val transcript = state.optString("text", "").trim()
                if (transcript.isNotEmpty()) {
                    // If Recents removed the task while the native Google recognizer was
                    // listening, relaunch the existing singleTask Activity with the exact
                    // final command. Android still controls whether BAL is allowed; the
                    // durable nativeSpeech poll remains the fallback on denial.
                    AssistInbox.surfaceForWake(applicationContext, transcript, seq)
                }
                if (nativeSpeechClientId != null) {
                    try { onNativeSpeechEnd?.invoke(state) } catch (_: RuntimeException) {}
                }
                broadcastNativeSpeech(seq, state)
            },
        )
        nativeSpeech = session
        // Allow Redmi/HyperOS AudioRecord and the janam player to fully release the
        // physical input path before Google SpeechRecognizer opens its own microphone.
        recycleHandler.postDelayed({
            if (instance !== this || !captureActive || isStoppedByUser || nativeSpeech !== session) return@postDelayed
            try {
                session.start(WakeNativeSpeechPolicy.sessionId(seq), WakeNativeSpeechPolicy.LANGUAGE, null)
            } catch (error: Exception) {
                android.util.Log.w(TAG, "Wake native recognizer unavailable: ${error.message}")
                WakeDiagnostics.error(applicationContext, "START")
                wakeAudioFocus?.release()
                session.destroy()
            }
            broadcastNativeSpeech(seq, nativeSpeechStateInternal())
        }, 200L)
    }

    /** UI-only accelerator (package-scoped broadcast); poll_wake_word stays the truth. */
    private fun broadcastNativeSpeech(seq: Int, state: JSObject) {
        try {
            val broadcast = android.content.Intent(ACTION_NATIVE_SPEECH).setPackage(packageName)
            broadcast.putExtra("seq", seq)
            broadcast.putExtra("listening", state.optBoolean("done", true) == false)
            broadcast.putExtra("partial", state.optString("partial", ""))
            broadcast.putExtra("text", state.optString("text", ""))
            sendBroadcast(broadcast)
        } catch (_: RuntimeException) {}
    }

    private fun nativeSpeechStateInternal(): JSObject {
        val session = nativeSpeech ?: return JSObject().apply {
            put("ok", false); put("done", true); put("text", ""); put("partial", ""); put("error", "")
        }
        return session.state(WakeNativeSpeechPolicy.sessionId(wakeNativeSeq)).apply {
            put("seq", wakeNativeSeq)
            put("listening", !optBoolean("done", true))
        }
    }

    private fun adoptNativeSpeechInternal(requestId: String, action: String): JSObject? {
        if (action == "audio") return null
        val session = nativeSpeech ?: return null
        val sessionId = WakeNativeSpeechPolicy.sessionId(wakeNativeSeq)
        when (action) {
            "start" -> {
                // A finished session may only be attached once (to hand over its final
                // text). A later JS recording is a new utterance: start a fresh session.
                if (session.state(sessionId).optBoolean("done", true)) {
                    cancelNativeSpeechInternal()
                    return null
                }
                nativeSpeechClientId = requestId
                try { session.bind(requestId) } catch (_: IllegalArgumentException) { return null }
                // JS attached to the service-owned session: the handoff is delivered once.
                if (handoffPending) {
                    handoffPending = false
                    clearPendingWake()
                }
            }
            "stop" -> {
                if (requestId != nativeSpeechClientId) return null
                session.stop(requestId)
            }
            "cancel" -> {
                // JS cancels either the session it attached to, or a service-owned session
                // that already finished and was consumed from poll_wake_word (session id).
                val bySession = requestId == sessionId
                if (requestId != nativeSpeechClientId && !bySession) return null
                nativeSpeechClientId = null
                cancelNativeSpeechInternal()
                if (handoffPending) {
                    handoffPending = false
                    clearPendingWake()
                }
                return JSObject().apply {
                    put("ok", true); put("done", true); put("text", ""); put("partial", ""); put("error", "")
                }
            }
            "poll" -> {
                if (requestId != nativeSpeechClientId) return null
            }
            else -> return null
        }
        return session.state(requestId).apply {
            put("adopted", true)
            put("seq", wakeNativeSeq)
            put("listening", !optBoolean("done", true))
        }
    }

    private fun cancelNativeSpeechInternal() {
        nativeSpeech?.destroy()
        nativeSpeech = null
        nativeSpeechClientId = null
        wakeAudioFocus?.release()
        releaseNativeSpeechPower()
    }

    private var engineGeneration = 0
    private fun newManager(): WakeWordManager {
        val generation = ++engineGeneration
        return WakeWordManager(
            applicationContext,
            onReady = {
                if (instance === this && generation == engineGeneration && !pausedForSpeech && !isStoppedByUser) {
                    lastError = null
                    onStartResult?.also { callback -> onStartResult = null; callback(true, null) }
                }
            },
            onFailure = { reason ->
                if (instance === this && generation == engineGeneration && !pausedForSpeech) {
                    lastError = reason
                    onStartResult?.also { callback -> onStartResult = null; callback(false, reason) }
                    manager?.release()
                    manager = null
                    clearPendingWake() // discard an interrupted capture, never deliver it as a command
                    releaseDetectionPower()
                    // Explicit stop after denial/exhaustion: no alarm, sticky restart storm
                    // or silent claim that another application's microphone can be taken.
                    stopSelf()
                }
            },
            acknowledging = { acknowledgement?.playing == true },
            onDetected = { _ ->
                // Manager has already released AudioRecord. Latch DORMANT before any
                // acknowledgement, UI callback, notification or TTS can race a restart.
                MicrophoneOwnership.beginConversation()
                setCaptureLease(true)
                // pauseForSpeechInternal releases old event locks; acquire this wake's
                // bounded CPU lease AFTER that pause so screen-off janam can run.
                acquireDetectionPower()
                // The wake→janam→recognizer window runs off the main thread (org.json + Keystore
                // decrypt + SpeechRecognizer IPC); keep the CPU up for its bounded lease.
                acquireNativeSpeechPower()
                val announce: (Boolean) -> Unit = { janamPlayed ->
                    if (instance === this && captureActive && !isStoppedByUser) {
                        handoffPending = true
                        val seq = wakeSeq.incrementAndGet()
                        pendingWakeSeq.set(seq)
                        publishWakeEntry()
                        AssistInbox.surfaceForWake(applicationContext)
                        // TEMPORARY FIELD DIAGNOSTICS — remove after Redmi 13X verification.
                        if (janamPlayed) WakeDiagnostics.janamDone(applicationContext)
                        // Native-only chain: janam finished, so SpeechRecognizer starts here in
                        // Kotlin with exclusive transient focus. No JS round-trip is awaited.
                        startWakeNativeSpeech(seq)
                        onDetected?.invoke()
                        releaseDetectionPower()
                    }
                }
                recycleHandler.postAtFrontOfQueue {
                    if (instance === this && captureActive && !isStoppedByUser) {
                        WakeDiagnostics.wake(applicationContext)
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
        releaseDetectionPower()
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
        if (captureActive || speechActive || MicrophoneOwnership.dormant() || !pausedForSpeech || isStoppedByUser || instance !== this) return
        if (releasing != null || MicrophoneOwnership.busy()) {
            recycleHandler.removeCallbacks(rearmRunnable)
            recycleHandler.postDelayed(rearmRunnable, 100L)
            return
        }
        pausedForSpeech = false
        if (manager == null) {
            val resumed = newManager()
            if (resumed.start()) {
                manager = resumed
                lastError = null
                scheduleRecycle()
            } else {
                lastError = resumed.lastError
                resumed.release()
                android.util.Log.w(TAG, "resume after speech failed: ${resumed.lastError}")
                scheduleRecovery()
            }
        }
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification(paused = false))
        } catch (_: Throwable) { }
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
            android.util.Log.i(TAG, "watchdog: recycle OK, still listening")
            scheduleRecycle()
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
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (manager == null) {
            lastError = null
            val mgr = newManager()
            val ok = mgr.start()
            android.util.Log.i(TAG, "manager.start() → $ok lastError=${mgr.lastError}")
            if (ok) {
                manager = mgr
                scheduleRecycle()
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
        return if (manager != null) START_STICKY else START_NOT_STICKY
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
        engineGeneration++
        recycleHandler.removeCallbacks(recycleRunnable)
        recycleHandler.removeCallbacks(recoveryRunnable)
        recycleHandler.removeCallbacks(captureLeaseTimeout)
        recycleHandler.removeCallbacks(rearmRunnable)
        try { (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(WAKE_NOTIF_ID) } catch (_: RuntimeException) { }
        releaseDetectionPower()
        releaseNativeSpeechPower()
        cancelNativeSpeechInternal()
        wakeAudioFocus?.release()
        wakeAudioFocus = null
        acknowledgement?.release()
        acknowledgement = null
        manager?.release()
        manager = null
        clearPendingWake() // release() can flush a final pre-roll; never replay it after shutdown
        pausedForSpeech = false
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
