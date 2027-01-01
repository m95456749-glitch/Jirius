package com.jarvis.phone

import android.app.Activity
import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import android.widget.TextView
import androidx.activity.result.ActivityResult
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.documentfile.provider.DocumentFile
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.BufferedReader
import java.io.FileReader
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

@InvokeArg
internal class NativeSpeechArgs {
    var action: String = ""
    var id: String = ""
    var language: String = "fa"
    var audio: String = ""
    var followUp: Boolean = false
}

@InvokeArg
internal class WakeTurnControlArgs {
    var action: String = ""
    var seq: Int = 0
    var outcome: String = "unknown"
    var deferRearm: Boolean = false
}

@InvokeArg
internal class WakeDebugTraceArgs {
    var trace: String = ""
    var stage: String = ""
    var detail: String = ""
}

@InvokeArg
internal class AudioCaptureArgs {
    var id: String = ""
    var source: String? = null
}

@InvokeArg
internal class CompanionArgs {
    /** "observe" (read the user's text/emotion), "remember", "context", "state", "policy",
     *  "barge", "turn". Unknown actions are rejected. */
    var action: String = ""
    var text: String = ""
    var kind: String = "fact"
}

@InvokeArg
internal class TapArgs {
    var index: Int = -1
    var observationGeneration: Long = -1L
    var selector: String = ""
    var expectedApp: String = ""
    var windowId: Int = -1
}

@InvokeArg
internal class TapXyArgs {
    var x: Int = 0
    var y: Int = 0
    var observationGeneration: Long = -1L
    var expectedApp: String = ""
}

@InvokeArg
internal class SetTextArgs {
    var index: Int = -1
    var text: String = ""
    var observationGeneration: Long = -1L
    var selector: String = ""
    var expectedApp: String = ""
    var windowId: Int = -1
}

@InvokeArg
internal class TypeTextArgs {
    var text: String = ""
    var index: Int = -1
    var observationGeneration: Long = -1L
    var selector: String = ""
    var expectedApp: String = ""
    var windowId: Int = -1
}

@InvokeArg
internal class WhatsAppConfigArgs {
    var enabled: Boolean = false
    var allowed: String = ""
}

@InvokeArg
internal class WhatsAppPollArgs {
    var since: Int = 0
}

@InvokeArg
internal class WhatsAppReplyArgs {
    var seq: Int = 0
    var text: String = ""
}

@InvokeArg
internal class ScrollArgs {
    var direction: String = "down"
}

@InvokeArg
internal class OpenAppArgs {
    var name: String = ""
}

@InvokeArg
internal class OpenUrlArgs {
    var url: String = ""
}

@InvokeArg
internal class VolumeArgs {
    var level: Int = 50
}

@InvokeArg
internal class WakeWordStartArgs {
    var resetUserStop: Boolean = false
    var captureActive: Boolean? = null
}

@InvokeArg
internal class SystemSettingsArgs {
    var target: String = ""
}

@InvokeArg
internal class HealthExportArgs {
    var diagnosticsJson: String = ""
}

@InvokeArg
internal class ArtifactArgs {
    var action: String = ""
    /** open: the title over the page. share: the file name. */
    var name: String = ""
    var content: String = ""
}

@InvokeArg
internal class AppUpdateArgs {
    var action: String = "status"
    var options: String = "{}"
}

@InvokeArg
internal class CloseAppArgs {
    var name: String = ""
}

@InvokeArg
internal class SpeakArgs {
    var text: String = ""
    // Jirius: "fa" or "en". Empty (an older JS call) leaves the last language alone.
    var language: String = ""
    // Only the explicit, separately consented Edge TTS route uses these optional fields.
    var engine: String = "android"
    var voice: String = ""
}

@InvokeArg
internal class EdgeSpeechStreamArgs {
    var action: String = ""
    var text: String = ""
    var language: String = "fa"
    var voice: String = ""
}

@InvokeArg
internal class TtsLanguageArgs {
    var language: String = "en"
}

@InvokeArg
internal class PcmSpeechBeginArgs {
    var language: String = "fa"
}

@InvokeArg
internal class PcmSpeechChunkArgs {
    var audioBase64: String = ""
}

@InvokeArg
internal class SwipeArgs {
    var startX: Int = 0
    var startY: Int = 0
    var endX: Int = 0
    var endY: Int = 0
    var duration: Long = 250
    var observationGeneration: Long = -1L
    var expectedApp: String = ""
}

@InvokeArg
internal class TaskBeginArgs {
    var taskId: String = ""
    var idempotencyKey: String = ""
    var goal: String = ""
    var deadlineAtMs: Long = 0L
    var risk: String = "R1"
    var sourceDeviceId: String = ""
    var capabilityProfileJson: String = ""
    var retryBudget: Int = 3
    var typedPlanJson: String = ""
}

@InvokeArg
internal class TaskCheckpointArgs {
    var taskId: String = ""
    var state: String = "executing"
    var step: Int = 0
    var receipt: String = ""
    var verifiedCheckpoint: String = ""
}

@InvokeArg
internal class TaskFinishArgs {
    var taskId: String = ""
    var state: String = "failed"
    var result: String = ""
    var verificationReceipt: String = ""
}

@InvokeArg
internal class TaskIdArgs {
    var taskId: String = ""
}

@InvokeArg
internal class ScheduleRoutinesArgs {
    /** [{name, hour, minute, days: [0-6, 0 = Sunday], lastRun}] — see RoutineAlarms. */
    var routinesJson: String = "[]"
}

@InvokeArg
internal class OperatorStartArgs {
    var taskId: String = ""
    var goal: String = ""
    /** The user approved an R2 (external side effect) goal up front. */
    var consent: Boolean = false
    /** Resolved model routes from the brain; see NativeOperator.RouteSpec. */
    var routesJson: String = ""
    /** The user wants to end up in the driven app (media, an open chat) — don't
     *  bring NEX back on success. */
    var stayInApp: Boolean = false
}

@InvokeArg
internal class OperatorStatusArgs {
    var taskId: String = ""
    /** Step lines already delivered; only newer ones are returned. */
    var since: Int = 0
}

@InvokeArg
internal class ConfigSecretNameArgs {
    var name: String = ""
}

@InvokeArg
internal class ConfigSecretSetArgs {
    var name: String = ""
    var value: String = ""
}

@InvokeArg
internal class TvShellArgs {
    var host: String = ""
    var command: String = ""
}

@InvokeArg
internal class ArrivalSyncArgs {
    var namesJson: String = "[]"
}

@InvokeArg
internal class AssistCloseArgs {
    var full: Boolean = false
}

@InvokeArg
internal class HomeNetworkArgs {
    var action: String = "status"
}

@InvokeArg
internal class WolSendArgs {
    var mac: String = ""
    var near: String = ""
}

@InvokeArg
internal class IdentityAuthArgs {
    var hostId: String = ""
    var nonce: String = ""
}

@InvokeArg
internal class IdentityEnvelopeArgs {
    var connectionNonce: String = ""
    var messageType: String = ""
    var taskId: String = ""
    var payloadDigest: String = ""
}

@InvokeArg
internal class IdentityPairingArgs {
    var hostId: String = ""
    var challengeId: String = ""
    var connectionNonce: String = ""
    var deviceName: String = "Aura phone"
}

@InvokeArg
internal class IdentityVerifyHostChallengeArgs {
    var publicKey: String = ""
    var expectedFingerprint: String = ""
    var hostId: String = ""
    var nonce: String = ""
    var expiresAt: Long = 0L
    var connectionId: String = ""
    var signature: String = ""
}

@InvokeArg
internal class IdentityVerifyHostEnvelopeArgs {
    var publicKey: String = ""
    var expectedFingerprint: String = ""
    var hostId: String = ""
    var connectionNonce: String = ""
    var counter: Long = 0L
    var messageType: String = ""
    var taskId: String = ""
    var payloadDigest: String = ""
    var signature: String = ""
}

@InvokeArg
internal class FileOpArgs {
    var uri: String = ""
    var path: String = ""
}

@InvokeArg
internal class CalendarArgs {
    /** add | remove | show */
    var action: String = ""
    var title: String = ""
    var notes: String = ""
    var startMillis: Long = 0
    var endMillis: Long = 0
    /** Event id returned by a previous `add`, for `remove`. */
    var eventId: Long = 0
}

@InvokeArg
internal class ClockArgs {
    /** alarm | timer | show_alarms | show_timers | dismiss_timer */
    var action: String = ""
    var label: String = ""
    var hour: Int = -1
    var minute: Int = 0
    /** Timer length in seconds. */
    var seconds: Int = 0
    /** Repeat days for an alarm: "daily", "weekdays", "weekends", or "mon,wed,fri". */
    var days: String = ""
}

/** One-step actions — see DirectActions.device for the action names. */
@InvokeArg
internal class DeviceActionArgs {
    var action: String = ""
    /** Brightness 0-100 (-1 = auto) or volume steps. */
    var value: Int = 0
    /** navigate: destination; play: what to play. */
    var query: String = ""
    /** play: spotify | youtube_music | "" */
    var app: String = ""
    /** navigate: driving | walking | bicycling */
    var mode: String = ""
}

@InvokeArg
internal class CommActionArgs {
    /** resolve | message | call */
    var action: String = ""
    /** resolve: the name or number the user said. */
    var to: String = ""
    var text: String = ""
    /** whatsapp | sms | phone | another messaging app's name */
    var app: String = ""
    /** message/call: what `resolve` returned and the user approved. */
    var name: String = ""
    var number: String = ""
    /** call on WhatsApp: video instead of voice. */
    var video: Boolean = false
}

@InvokeArg
internal class NotificationActionArgs {
    /** read | request_access */
    var action: String = ""
    var app: String = ""
    var from: String = ""
}

/** Boundary validation for durable journal content.
 *
 * Room intentionally has no screenshot/blob/evidence-text column. Structured values
 * are parsed and scanned again natively so a compromised WebView cannot smuggle a
 * credential, OTP, bearer, cookie or base64 screenshot into a JSON-shaped field.
 */
internal object TaskJournalPayloadPolicy {
    private val opaqueId = Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
    private val secretAssignment = Regex(
        // Raw strings take ONE backslash: this used to say `\\b`, a literal backslash,
        // so the filter never matched anything (fixed 2026-09-25).
        """(?i)\b(password|passwd|passcode|otp|one[-_ ]?time[-_ ]?password|secret|""" +
            """api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|cookie)""" +
            """\b\s*[:=]\s*\S+""",
    )
    private val dataImage = Regex("(?i)data:image/[^;]+;base64,")
    private val longBase64 = Regex("(?i)(?:[A-Za-z0-9+/]{256,}={0,2})")
    private val forbiddenKeys = setOf(
        "password", "passwd", "passcode", "otp", "onetimepassword", "secret",
        "apikey", "accesstoken", "refreshtoken", "authtoken", "authorization",
        "cookie", "cookies", "screenshot", "screenshotbase64", "image", "imagebase64",
        "base64", "clipboard",
    )

    fun safeId(value: String): String? = value.trim().takeIf { opaqueId.matches(it) }

    fun safeRisk(value: String): String? = value.trim().takeIf {
        it in setOf("R0", "R1", "R2", "R3")
    }

    fun safeText(value: String, maxChars: Int, allowEmpty: Boolean = true): String? {
        val text = value.trim()
        if (!allowEmpty && text.isEmpty()) return null
        if (text.length > maxChars) return null
        if (dataImage.containsMatchIn(text) || longBase64.containsMatchIn(text)) return null
        if (secretAssignment.containsMatchIn(text)) return null
        return text
    }

    fun capabilityProfile(raw: String): String? {
        val normalized = safeJson(raw, DEFAULT_CAPABILITY_PROFILE_JSON, 16_000) ?: return null
        val root = runCatching { JSONObject(normalized) }.getOrNull() ?: return null
        if (!root.has("version") || root.optJSONArray("capabilities") == null) return null
        return normalized
    }

    fun typedPlan(raw: String): String? {
        val normalized = safeJson(raw, DEFAULT_TYPED_PLAN_JSON, 64_000) ?: return null
        val root = runCatching { JSONObject(normalized) }.getOrNull() ?: return null
        if (!root.has("version") || root.optJSONArray("steps") == null) return null
        return normalized
    }

    fun verifiedCheckpoint(raw: String): String? {
        if (raw.isBlank()) return ""
        val normalized = safeJson(raw, "", 8_000) ?: return null
        val root = runCatching { JSONObject(normalized) }.getOrNull() ?: return null
        if (!root.has("version") || root.optString("kind").isBlank()) return null
        return normalized
    }

    private fun safeJson(raw: String, fallback: String, maxChars: Int): String? {
        val text = raw.trim().ifEmpty { fallback }
        if (text.isEmpty() || text.length > maxChars) return null
        val value = runCatching { JSONTokener(text).nextValue() }.getOrNull() ?: return null
        if (value !is JSONObject || unsafeJson(value)) return null
        return value.toString()
    }

    private fun unsafeJson(value: Any?): Boolean = when (value) {
        is JSONObject -> {
            val keys = value.keys()
            var unsafe = false
            while (keys.hasNext() && !unsafe) {
                val key = keys.next()
                val normalizedKey = key.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]"), "")
                unsafe = normalizedKey in forbiddenKeys || unsafeJson(value.opt(key))
            }
            unsafe
        }
        is JSONArray -> (0 until value.length()).any { unsafeJson(value.opt(it)) }
        is String -> dataImage.containsMatchIn(value) || longBase64.containsMatchIn(value) ||
            secretAssignment.containsMatchIn(value)
        else -> false
    }
}

/**
 * The Tauri bridge to the accessibility service. Each @Command maps to a JS
 * `invoke("plugin:phone|<command>")` call. Methods are named to match the camelCase
 * names the Rust mobile layer forwards (run_mobile_plugin("isEnabled", …) etc.).
 */
@InvokeArg
class GestureStartArgs {
    var holdMs: Int = 600
    var releaseMs: Int = 400
    var confidence: Float = 0.8f
}

@TauriPlugin(permissions = [Permission(alias = "microphone", strings = [android.Manifest.permission.RECORD_AUDIO])])
class PhonePlugin(private val activity: Activity) : Plugin(activity) {
    companion object {
        @Volatile
        var currentActivity: Activity? = null
            private set
        @Volatile
        private var currentPlugin: PhonePlugin? = null
        const val REMINDER_CHANNEL_ID = "jarvis_reminders"
        private const val EDGE_TTS_CONSENT_NAME = "edgeTtsConsent"
        private const val EDGE_TTS_CONSENT_VERSION = "edge-tts-transcript-v1"
        private val VERIFICATION_RECEIPT =
            Regex("^aura\\.verify\\.v1:(model|deterministic):[a-f0-9]{64}$")

        /** Native wake completion enters the same Activity-backed SpeechRecognizer here,
         *  with no JavaScript/Tauri command required to start recording. */
        @JvmStatic
        fun startNativeSpeechDirect(activity: Activity) {
            val main = android.os.Handler(android.os.Looper.getMainLooper())
            val start = Runnable {
                val liveActivity = currentActivity?.takeUnless { it.isFinishing || it.isDestroyed }
                    ?: activity.takeUnless { it.isFinishing || it.isDestroyed }
                if (liveActivity == null) {
                    return@Runnable
                }
                val plugin = currentPlugin
                if (plugin == null || plugin.activity !== liveActivity) {
                    return@Runnable
                }
                currentActivity = liveActivity
                plugin.startNativeSpeechDirectOnMain(liveActivity)
            }
            val handoff = Runnable {
                WakeWordService.pauseForSpeech {
                    // pauseForSpeech completes only after the AudioRecord reader has
                    // stopped and released its driver handle. Start on the next main-loop
                    // turn without an additional fixed settle delay.
                    if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) start.run()
                    else main.post(start)
                }
            }
            if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) handoff.run()
            else main.post(handoff)
        }
    }

    init {
        currentActivity = activity
        currentPlugin = this
    }

    // An exception escaping a launch would kill the process (and the wake word and STOP
    // with it); logged instead. Commands whose caller has no timeout use launchCommand.
    private val autonomyScope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO + CoroutineExceptionHandler { _, e ->
            android.util.Log.e("PhonePlugin", "background command failed", e)
        },
    )

    /** A command whose caller waits with no timeout (the task journal, the operator): a
     *  throw answers with a failure instead of leaving the turn waiting forever. */
    private fun launchCommand(invoke: Invoke, body: suspend CoroutineScope.() -> Unit) =
        autonomyScope.launch {
            try {
                body()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.e("PhonePlugin", "command failed", e)
                invoke.resolve(result(false, "The phone couldn't do that: ${e.message ?: e.javaClass.simpleName}"))
            }
        }
    @Command
    fun appUpdate(invoke: Invoke) {
        val args = invoke.parseArgs(AppUpdateArgs::class.java)
        autonomyScope.launch {
            try {
                val data = AppUpdates.command(activity.applicationContext, activity, args.action, JSONObject(args.options))
                invoke.resolve(JSObject().apply { data.keys().forEach { key -> put(key, data.get(key)) } })
            } catch (e: Exception) { invoke.reject(e.message ?: "Update service unavailable.") }
        }
    }
    private val autonomyDao by lazy { AutonomyTaskDatabase.get(activity).tasks() }
    private val deviceIdentity by lazy { DeviceIdentityManager(activity.applicationContext) }
    private val secureSecrets by lazy { SecureSecretStore(activity.applicationContext) }
    /** Pillar 1: conversational turn state, emotion, prosody and persistent companion
     *  memory. Pillar 2: thermal-aware resource policy. Everything runs off the UI thread.
     *  Held via Lazy so onDestroy can tell whether it was ever created before shutting it
     *  down (never construct it just to dispose of it). */
    private val conversationalLazy = lazy { ConversationalEngine(activity.applicationContext) }
    private val conversational by conversationalLazy
    private val tvAdb by lazy { TvAdb(activity.applicationContext) }

    override fun load(webView: WebView) {
        super.load(webView)
        nativeSpeechWebView = webView
        currentActivity = activity
        WakeWordService.diagnosticEventSink = { stage, seq, status, reason, monotonicMs, durationMs, bytes, encodedLength, attemptId ->
            try {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    PassiveDiagnosticBoundary.emitIfListening(
                        { hasListener("voice-pipeline-diagnostic") },
                        {
                            val payload = JSObject().apply {
                                put("source", "NATIVE"); put("stage", stage); put("turnId", if (attemptId.isNotEmpty()) attemptId else seq.toString())
                                put("status", status); put("reasonCode", reason); put("monotonicMs", monotonicMs.toDouble())
                                if (durationMs >= 0) put("durationMs", durationMs.toDouble())
                                if (bytes >= 0) put("bytes", bytes); if (encodedLength >= 0) put("encodedLength", encodedLength)
                            }
                            trigger("voice-pipeline-diagnostic", payload)
                        },
                    )
                }
            } catch (_: Throwable) { /* queue failure cannot affect voice operations */ }
        }
        WakeWordService.leaseEventSink = { stage, status, reason, count, monotonicMs, durationMs ->
            try {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    PassiveDiagnosticBoundary.emitIfListening(
                        { hasListener("voice-pipeline-diagnostic") },
                        {
                            val payload = JSObject().apply {
                                put("source", "NATIVE"); put("stage", stage); put("status", status)
                                put("reasonCode", reason); put("monotonicMs", monotonicMs.toDouble()); put("count", count)
                                if (durationMs >= 0) put("durationMs", durationMs.toDouble())
                            }
                            trigger("voice-pipeline-diagnostic", payload)
                        },
                    )
                }
            } catch (_: Throwable) { /* diagnostics never affect voice operations */ }
        }
        currentPlugin = this
        AppUpdates.initialize(activity)
        AppUpdates.listener = { trigger("app-update", JSObject()) }
        createReminderChannel()
        requestNotificationPermission()
        AutonomyRecoveryWorker.enqueue(activity)
        MediaSaves.watch(activity.applicationContext)
        // ~3s of loadLabel calls, paid now in the background instead of by the first task.
        Thread({ LauncherApps.all(activity.applicationContext) }, "launcher-apps-warmup").start()
    }

    /** Android 13+ drops notify() SILENTLY without this runtime grant — declaring it in
     *  the manifest is not enough. It was never requested, so phone-task results and
     *  reminders never showed (found 2026-09-23: granted=false, no log, no exception). */
    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val perm = android.Manifest.permission.POST_NOTIFICATIONS
        if (androidx.core.content.ContextCompat.checkSelfPermission(activity, perm) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            androidx.core.app.ActivityCompat.requestPermissions(activity, arrayOf(perm), 102)
        }
    }

    private fun createReminderChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                REMINDER_CHANNEL_ID,
                "NEX Reminders",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply { description = "Reminders and timers you asked NEX to set." }
            nm.createNotificationChannel(channel)
        }
    }

    private fun service(): JarvisAccessibilityService? = JarvisAccessibilityService.instance

    // ── Native text-to-speech ───────────────────────────────────────────────────
    // Android System WebView does NOT implement window.speechSynthesis, so the JS
    // TTS is a no-op on-device. Dilara uses native Edge PCM playback; the optional
    // bundled engine is explicit offline playback. Android System TTS is never initialized.
    private var localAcknowledgement: WakeAcknowledgement? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var ttsInitializationFinished = false
    private var pendingSpeak: String? = null
    // Jirius: the TTS language follows the app language ("fa" → fa-IR, else en-GB).
    // `ttsLanguageStatus` is reported through pollSpeaking so the UI can warn when the
    // engine has no Persian voice instead of silently reading Persian with an English one.
    private var ttsLanguage = "en"
    private var configuredTtsLanguage: String? = null
    @Volatile
    private var ttsLanguageStatus = "unknown"

    // True while an utterance is actually sounding. The engine has no
    // language-agnostic "duration" API, so JS previously held its "speaking" HUD
    // state (and the stop-until-done button) for an ESTIMATED duration instead of
    // real completion — on longer replies the estimate ran out early and the STOP
    // control vanished while NEX was still audibly talking. UtteranceProgressListener
    // gives the real start/end, polled by JS the same reliable way wake-word
    // detections are (pollSpeaking below) rather than the flaky Tauri event bridge.
    @Volatile
    private var speaking = false
    // Persist until the next speak request so the JS poll cannot miss a fast failure.
    @Volatile
    private var speechError: String? = null

    // ── Paired Persian and English engines ─────────────────────────────────────────────
    // The bundled Persian neural engine is optional and loaded by reflection. Persian runs
    // use it; Latin runs use Android's native en-US/en-GB voice, sequentially in one session.
    @Volatile private var embedded: EmbeddedSpeaker? = null
    private var embeddedLookedUp = false
    @Volatile private var voicePluginDestroyed = false
    private var speechAudioSession: SpeechAudioSession? = null
    @Volatile private var pcmSpeechPlayer: PcmSpeechPlayer? = null
    @Volatile private var pcmSpeechEngine: String? = null
    private val edgeTtsLock = Any()
    @Volatile private var activeEdgeTtsClient: EdgeTtsWebSocket? = null
    @Volatile private var edgeTtsSpeechQueue: EdgeTtsSpeechQueue? = null
    // Keep the worker handle through audio drain so the cleanup reaper can join it.
    @Volatile private var edgeTtsThread: Thread? = null
    @Volatile private var edgeTtsConsentGranted = false
    @Volatile private var edgeTtsConsentChanging = false
    @Volatile private var edgeTtsConsentBlocked = false

    /** Bumped by every new utterance and by stop(): the playback sequence checks it before each
     *  step, so a superseded reply stops instead of carrying on over the next one. */
    @Volatile private var speakGeneration = 0

    /** Advances the current sequence after a system-engine (Latin) run finishes. */
    private var systemAdvance: (() -> Unit)? = null
    private var systemUtteranceId: String? = null
    private var systemUtteranceCounter = 0L

    // Rolling /proc/stat sample for CPU % (needs two reads).
    private var lastCpuIdle = 0L
    private var lastCpuTotal = 0L
    private var lastCpuPct = 0

    // ── On-device wake word (openWakeWord — same family as desktop Python backend) ──
    // Runs in WakeWordService (a foreground service), NOT held directly here — a plain
    // object tied to this plugin/Activity died the instant the screen locked or the
    // app left the foreground (Android revokes mic access from backgrounded apps
    // outright unless a foreground service with the "microphone" type is holding it).

    private fun ensureTts() {
        ensureEmbedded()
        if (tts != null || ttsInitializationFinished) return
        tts = TextToSpeech(activity.applicationContext) { status ->
            activity.runOnUiThread {
                ttsReady = status == TextToSpeech.SUCCESS
                ttsInitializationFinished = true
                tts?.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) { speaking = true }
                    override fun onDone(utteranceId: String?) { activity.runOnUiThread { advanceSystemSpeech(utteranceId) } }
                    @Deprecated("Deprecated by Android")
                    override fun onError(utteranceId: String?) { activity.runOnUiThread { failSystemSpeech(utteranceId, "English system voice failed.") } }
                    override fun onError(utteranceId: String?, errorCode: Int) { activity.runOnUiThread { failSystemSpeech(utteranceId, "English system voice failed ($errorCode).") } }
                })
                pendingSpeak?.let { pendingSpeak = null; startSpeech(it) }
            }
        }
    }

    /** Optional bundled Persian neural engine, paired with the phone's native English voice. */
    @Synchronized
    private fun ensureEmbedded() {
        if (voicePluginDestroyed || embeddedLookedUp) return
        embeddedLookedUp = true
        embedded = try {
            val clazz = Class.forName("com.jarvis.phone.EmbeddedTts")
            clazz.getConstructor(Context::class.java).newInstance(activity) as EmbeddedSpeaker
        } catch (_: Throwable) {
            null
        }
    }

    private fun embeddedReady(): Boolean = embedded?.ok() == true

    /** Native fail-closed guard; the webview also checks consent before choosing this route. */
    private fun refreshEdgeTtsConsent(): Boolean {
        if (edgeTtsConsentChanging || edgeTtsConsentBlocked) {
            edgeTtsConsentGranted = false
            return false
        }
        val granted = try {
            secureSecrets.get(EDGE_TTS_CONSENT_NAME) == EDGE_TTS_CONSENT_VERSION
        } catch (_: Throwable) {
            false
        }
        if (edgeTtsConsentChanging || edgeTtsConsentBlocked) {
            edgeTtsConsentGranted = false
            return false
        }
        edgeTtsConsentGranted = granted
        return granted
    }

    /** Revoke the in-memory grant first, so a delayed secure-store write cannot race a request. */
    private fun beginEdgeTtsConsentChange() {
        edgeTtsConsentChanging = true
        edgeTtsConsentBlocked = true
        edgeTtsConsentGranted = false
        activity.runOnUiThread {
            if (pcmSpeechEngine == "edge" || activeEdgeTtsClient != null || edgeTtsThread != null)
                cancelSpeech()
        }
    }

    private fun finishEdgeTtsConsentChange(granted: Boolean, saved: Boolean) {
        edgeTtsConsentGranted = saved && granted
        edgeTtsConsentBlocked = !saved
        edgeTtsConsentChanging = false
    }

    /** Close the current Edge socket before interrupting its worker; socket close unblocks reads. */
    private fun cancelEdgeTts(): Thread? {
        val (client, worker) = synchronized(edgeTtsLock) {
            val currentClient = activeEdgeTtsClient
            val currentWorker = edgeTtsThread
            activeEdgeTtsClient = null
            currentClient to currentWorker
        }
        edgeTtsSpeechQueue?.cancel()
        edgeTtsSpeechQueue = null
        client?.cancel()
        worker?.interrupt()
        return worker
    }

    private fun registerEdgeTtsClient(client: EdgeTtsWebSocket, generation: Int): Boolean =
        synchronized(edgeTtsLock) {
            if (generation != speakGeneration || voicePluginDestroyed || !edgeTtsConsentGranted) false
            else {
                activeEdgeTtsClient = client
                true
            }
        }

    private fun clearEdgeTtsClient(client: EdgeTtsWebSocket) {
        synchronized(edgeTtsLock) {
            if (activeEdgeTtsClient === client) activeEdgeTtsClient = null
        }
    }

    /** Run blocking cleanup off-main; completion is dispatched exactly once on every exit. */
    private fun reapSpeechWorkers(
        player: PcmSpeechPlayer?,
        edgeWorker: Thread?,
        onMain: () -> Unit,
    ) {
        val completionPosted = java.util.concurrent.atomic.AtomicBoolean(false)
        val finish = {
            if (completionPosted.compareAndSet(false, true)) {
                synchronized(edgeTtsLock) {
                    if (edgeTtsThread === edgeWorker) edgeTtsThread = null
                }
                val callback = Runnable {
                    try { onMain() }
                    catch (error: Throwable) {
                        android.util.Log.e("PhonePlugin", "speech completion callback failed", error)
                    }
                }
                try { activity.runOnUiThread(callback) }
                catch (error: Throwable) {
                    android.util.Log.e("PhonePlugin", "could not post speech completion to Activity", error)
                    android.os.Handler(android.os.Looper.getMainLooper()).post(callback)
                }
            }
        }
        val needsJoin = player != null || edgeWorker?.isAlive == true
        if (!needsJoin) {
            finish()
            return
        }
        Thread({
            var interrupted = false
            try {
                if (player?.awaitStopped(10_000L) == false) {
                    android.util.Log.w("PhonePlugin", "PCM worker exceeded cleanup deadline; stopping it")
                    player.stop()
                    player.awaitStopped(2_000L)
                }
                if (edgeWorker != null && edgeWorker !== Thread.currentThread() && edgeWorker.isAlive) {
                    edgeWorker.join(10_000L)
                    if (edgeWorker.isAlive) {
                        android.util.Log.w("PhonePlugin", "Edge worker exceeded cleanup deadline; interrupting it")
                        synchronized(edgeTtsLock) {
                            if (edgeTtsThread === edgeWorker) activeEdgeTtsClient?.cancel()
                        }
                        edgeWorker.interrupt()
                        edgeWorker.join(2_000L)
                    }
                }
            } catch (failure: InterruptedException) {
                interrupted = true
                android.util.Log.w("PhonePlugin", "speech cleanup reaper was interrupted", failure)
                try { player?.stop() } catch (_: Throwable) { }
                try {
                    synchronized(edgeTtsLock) {
                        if (edgeTtsThread === edgeWorker) activeEdgeTtsClient?.cancel()
                    }
                    edgeWorker?.interrupt()
                } catch (_: Throwable) { }
            } catch (failure: Throwable) {
                android.util.Log.e("PhonePlugin", "unexpected speech cleanup failure", failure)
                try { player?.stop() } catch (_: Throwable) { }
                try {
                    synchronized(edgeTtsLock) {
                        if (edgeTtsThread === edgeWorker) activeEdgeTtsClient?.cancel()
                    }
                    edgeWorker?.interrupt()
                } catch (_: Throwable) { }
            } finally {
                finish()
                if (interrupted) Thread.currentThread().interrupt()
            }
        }, "arvo-speech-reaper").apply {
            isDaemon = true
            start()
        }
    }

    private fun failSpeech(message: String) {
        speechError = message
        cancelSpeech()
    }

    private fun failSystemSpeech(utteranceId: String?, message: String) {
        if (utteranceId != null && utteranceId == systemUtteranceId) failSpeech(message)
    }

    /** A system-engine run finished: carry on with the rest of the reply. */
    private fun advanceSystemSpeech(utteranceId: String?) {
        if (utteranceId == null || utteranceId != systemUtteranceId) return
        val advance = systemAdvance
        systemAdvance = null
        systemUtteranceId = null
        advance?.invoke()
    }

    /**
     * Pick the voice for [ttsLanguage]. Persian (fa-IR) is the Jirius default; when the
     * engine has no Persian voice we say so ([ttsLanguageStatus] = "unavailable") and fall
     * back to English rather than reading Persian with a voice that can't pronounce it.
     */
    private fun configureTtsVoice(language: String = ttsLanguage) {
        val engine = tts ?: return
        configuredTtsLanguage = language
        try {
            engine.setSpeechRate(0.93f)
            engine.setPitch(1.02f)
            val wanted = if (language == "fa") Locale("fa", "IR") else Locale.UK
            val availability = try {
                engine.isLanguageAvailable(wanted)
            } catch (_: Exception) {
                TextToSpeech.LANG_NOT_SUPPORTED
            }
            if (availability >= 0) {
                engine.language = wanted
                if (language == ttsLanguage) ttsLanguageStatus = "available"
                pickTtsVoice(engine, wanted.language)
            } else {
                // No Persian voice installed: fall back to the engine's English default.
                engine.language = Locale.UK
                if (language == ttsLanguage) ttsLanguageStatus = "unavailable"
                pickTtsVoice(engine, "en")
            }
        } catch (_: Exception) {
            if (language == ttsLanguage) ttsLanguageStatus = "unknown"
        }
    }

    /** Prefer the highest-quality available voice for [lang], then locale and latency. */
    private fun pickTtsVoice(engine: TextToSpeech, lang: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return
        val voices = engine.voices ?: return
        val pool = voices.filter { v -> (v.locale?.language ?: "") == lang }
        // Never select a voice of another language just because the desired pool is empty.
        val candidates = pool
        val country = engine.language?.country?.takeIf { it.isNotBlank() }
            ?: if (lang == "fa") "IR" else "US"
        val picked = candidates.maxWithOrNull(
            compareBy<android.speech.tts.Voice> { it.quality }
                .thenBy { (it.locale?.country ?: "").equals(country, ignoreCase = true) }
                .thenBy {
                    val name = it.name.lowercase()
                    name.contains("neural") || name.contains("enhanced") || name.contains("premium")
                }
                .thenBy { -it.latency },
        )
        if (picked != null) engine.voice = picked
    }

    /** Keep speech focus across all Persian-neural and native-English chunks in one reply. */
    private fun getSpeechAudioSession(): SpeechAudioSession {
        return speechAudioSession ?: SpeechAudioSession(AndroidSpeechAudioBackend(activity)) {
            // Callbacks are on main. An interrupted reply is not a completed reply.
            failSpeech("Audio playback was interrupted.")
        }.also { speechAudioSession = it }
    }

    private fun startSpeech(text: String) {
        val generation = ++speakGeneration
        stopCurrentSpeech()
        pcmSpeechPlayer?.stop()
        pcmSpeechPlayer = null
        WakeWordService.pauseForSpeech()
        val session = try { getSpeechAudioSession() } catch (_: Exception) {
            failSpeech("Could not initialize Android audio playback.")
            return
        }
        if (!session.begin()) {
            failSpeech("Android audio focus was not granted.")
            return
        }
        speaking = true
        val parts = TtsSegments.split(text, defaultPersian = ttsLanguage == "fa")
        playParts(generation, parts, 0)
    }

    private fun playParts(generation: Int, parts: List<TtsSegments.Part>, index: Int) {
        if (generation != speakGeneration) return
        if (index >= parts.size) {
            speaking = false
            speechAudioSession?.end()
            WakeWordService.resumeAfterSpeech()
            return
        }
        val part = parts[index]
        if (part.persian) {
            val voice = embedded
            if (voice == null || !embeddedReady()) {
                failSpeech("Built-in Persian voice unavailable.")
                return
            }
            voice.speak(part.text, 0.97f) { finished, error ->
                activity.runOnUiThread {
                    if (generation != speakGeneration) return@runOnUiThread
                    when {
                        error != null -> failSpeech("Built-in Persian voice playback failed: $error")
                        finished -> playParts(generation, parts, index + 1)
                        else -> failSpeech("Persian voice playback stopped before completion.")
                    }
                }
            }
            return
        }

        // Latin-script runs use a real English locale/voice; the system language is not
        // changed. Queue one segment at a time on the same AudioFocus session.
        val engine = tts
        if (engine == null || !ttsReady) {
            failSpeech("English system voice is unavailable.")
            return
        }
        val us = Locale.US
        val gb = Locale.UK
        val englishLocale = listOf(us, gb).firstOrNull { locale ->
            try { engine.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE }
            catch (_: Exception) { false }
        }
        if (englishLocale == null) {
            failSpeech("No en-US or en-GB system voice is installed.")
            return
        }
        engine.language = englishLocale
        engine.setSpeechRate(1.0f)
        pickTtsVoice(engine, "en")
        val utteranceId = "nex-en-${++systemUtteranceCounter}"
        systemUtteranceId = utteranceId
        systemAdvance = { playParts(generation, parts, index + 1) }
        val result = engine.speak(part.text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
        if (result == TextToSpeech.ERROR) failSpeech("English system voice rejected the segment.")
    }

    /** Silence whatever is playing and invalidate the current sequence. */
    private fun stopCurrentSpeech() {
        localAcknowledgement?.release()
        localAcknowledgement = null
        systemUtteranceId = null
        systemAdvance = null
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        embedded?.stop()
    }

    /** Stop both voices; resolve only after the PCM and Edge workers have actually exited. */
    private fun cancelSpeech(afterWorkersClosed: (() -> Unit)? = null) {
        val generation = ++speakGeneration
        localAcknowledgement?.release()
        localAcknowledgement = null
        EdgeTtsWebSocket.closeWarmSession()
        val edgeWorker = cancelEdgeTts()
        val player = pcmSpeechPlayer
        pendingSpeak = null
        speaking = false
        player?.stop()
        stopCurrentSpeech()
        speechAudioSession?.end()
        reapSpeechWorkers(player, edgeWorker) {
            if (pcmSpeechPlayer === player) {
                pcmSpeechPlayer = null
                pcmSpeechEngine = null
            }
            if (generation == speakGeneration) WakeWordService.resumeAfterSpeech()
            afterWorkersClosed?.invoke()
        }
    }

    @Command
    fun speak(invoke: Invoke) {
        val args = invoke.parseArgs(SpeakArgs::class.java)
        val text = args.text.trim()
        if (text.isEmpty()) {
            invoke.resolve(result(true, "nothing to say"))
            return
        }
        // A legacy/UI acknowledgement request must never enter any TTS engine.
        if (text.replace(Regex("[؟?!.\\s]"), "") == "جانم") {
            activity.runOnUiThread {
                cancelSpeech {
                    if (voicePluginDestroyed) { invoke.resolve(result(false, "Voice plugin closed")); return@cancelSpeech }
                    speechError = null
                    WakeWordService.pauseForSpeech()
                    val generation = speakGeneration
                    val local = WakeAcknowledgement(activity, R.raw.janam)
                    localAcknowledgement = local
                    speaking = true
                    val started = local.play { ok ->
                        if (generation == speakGeneration) {
                            speaking = false
                            if (!ok) speechError = "پخش فایل محلی دلارا ناموفق بود؛ صدای سیستم غیرفعال است."
                            WakeWordService.resumeAfterSpeech()
                        }
                    }
                    invoke.resolve(result(started, if (started) "Local Dilara acknowledgement" else "Local Dilara audio unavailable; no TTS fallback"))
                }
            }
            return
        }
        if (args.engine.equals("edge", ignoreCase = true)) {
            if (text.toByteArray(Charsets.UTF_8).size > 64 * 1024) {
                invoke.resolve(result(false, "Edge TTS text is too long for one safe request."))
                return
            }
            startEdgeTtsSpeech(args, text, invoke)
            return
        }
        activity.runOnUiThread {
            speechError = null
            speakGeneration++
            cancelEdgeTts()
            pendingSpeak = null
            speaking = false
            pcmSpeechPlayer?.stop()
            pcmSpeechPlayer = null
            pcmSpeechEngine = null
            stopCurrentSpeech()
            WakeWordService.pauseForSpeech()
            if (args.language == "fa" || args.language == "en") ttsLanguage = args.language
            ensureTts()
            if (ttsReady || ttsInitializationFinished) {
                if (ttsReady) configureTtsVoice()
                startSpeech(text)
            } else {
                pendingSpeak = text
                // The command is accepted and waiting for system TTS initialization.
                speaking = true
            }
            invoke.resolve(result(true, "speaking"))
        }
    }

    /**
     * Start/append/finish/cancel a sentence-streamed Edge utterance. Its bounded native queue
     * lets the WebView back-pressure the Edge worker without holding the whole LLM reply.
     */
    @Command
    fun edgeSpeechStream(invoke: Invoke) {
        val args = invoke.parseArgs(EdgeSpeechStreamArgs::class.java)
        when (args.action.trim().lowercase(Locale.ROOT)) {
            "start" -> {
                val text = args.text.trim()
                if (text.toByteArray(Charsets.UTF_8).size > 64 * 1024) {
                    invoke.resolve(result(false, "Edge TTS stream text exceeds the safe limit."))
                    return
                }
                val speakArgs = SpeakArgs().apply {
                    this.text = text
                    language = args.language
                    engine = "edge"
                    voice = args.voice
                }
                startEdgeTtsSpeech(speakArgs, text, invoke, streaming = true)
            }
            "append" -> {
                val queue = edgeTtsSpeechQueue
                if (pcmSpeechEngine != "edge" || queue == null || !edgeTtsConsentGranted || edgeTtsConsentChanging || edgeTtsConsentBlocked) {
                    invoke.resolve(result(false, "No consented Edge TTS stream is accepting text."))
                } else if (!queue.offer(args.text)) {
                    invoke.resolve(result(false, "Edge TTS stream queue is closed or over its safe limit."))
                } else {
                    invoke.resolve(result(true, "Edge TTS sentence queued"))
                }
            }
            "finish" -> {
                val queue = edgeTtsSpeechQueue
                if (queue == null || !queue.finish())
                    invoke.resolve(result(false, "Edge TTS stream is not accepting a final signal."))
                else invoke.resolve(result(true, "Edge TTS stream finished"))
            }
            "cancel" -> activity.runOnUiThread {
                cancelSpeech { invoke.resolve(result(true, "Edge TTS stream cancelled")) }
            }
            "prewarm" -> prewarmEdgeTts(args, invoke)
            else -> invoke.resolve(result(false, "Unknown Edge TTS stream action."))
        }
    }

    /** Open the Edge TLS/WebSocket session while the user is still finishing their sentence.
     *  Nothing is sent (consent is checked here and again before any synthesis); a failure
     *  is silent — the worker opens its own connection when the first sentence arrives. */
    private fun prewarmEdgeTts(args: EdgeSpeechStreamArgs, invoke: Invoke) {
        activity.runOnUiThread {
            if (voicePluginDestroyed || activity.isFinishing || activity.isDestroyed ||
                edgeTtsSpeechQueue != null || pcmSpeechEngine == "edge" || !refreshEdgeTtsConsent()) {
                invoke.resolve(result(true, "Edge TTS pre-warm skipped"))
                return@runOnUiThread
            }
            val language = if (args.language == "en") "en" else "fa"
            val voice = when {
                language == "en" || args.voice == "en-US-EmmaMultilingualNeural" -> "en-US-EmmaMultilingualNeural"
                args.voice == "fa-IR-FaridNeural" -> "fa-IR-FaridNeural"
                else -> "fa-IR-DilaraNeural"
            }
            val generation = speakGeneration
            Thread({ EdgeTtsWebSocket.prewarm(voice) {
                generation == speakGeneration && !voicePluginDestroyed && edgeTtsConsentGranted
            } }, "arvo-edge-prewarm").apply { isDaemon = true }.start()
            invoke.resolve(result(true, "Edge TTS pre-warm started"))
        }
    }

    /** Create the same bounded 24 kHz PCM player used by Gemini and Edge. Main thread only. */
    private fun createPcmSpeechPlayer(generation: Int, engine: String): PcmSpeechPlayer {
        val session = getSpeechAudioSession()
        if (!session.begin()) throw IllegalStateException("Android audio focus was not granted.")

        lateinit var player: PcmSpeechPlayer
        player = PcmSpeechPlayer(AndroidPcmAudioSink(), PcmSpeechPlayer.SAMPLE_RATE) { error ->
            val edgeWorker = if (engine == "edge") synchronized(edgeTtsLock) { edgeTtsThread } else null
            reapSpeechWorkers(player, edgeWorker) {
                if (pcmSpeechPlayer === player) {
                    pcmSpeechPlayer = null
                    pcmSpeechEngine = null
                }
                if (generation == speakGeneration && !voicePluginDestroyed) {
                    try {
                        if (error != null) speechError = error
                        try { conversational.onSpeakingFinished(android.os.SystemClock.elapsedRealtime()) } catch (_: Throwable) { }
                    } finally {
                        // Completion always clears the spoken state and transfers capture back.
                        speaking = false
                        try { speechAudioSession?.end() } catch (_: Throwable) { }
                        try { WakeWordService.resumeAfterSpeech() } catch (failure: Throwable) {
                            android.util.Log.e("PhonePlugin", "wake-word resume after speech failed", failure)
                        }
                    }
                }
            }
        }
        if (!player.start()) throw IllegalStateException("Could not initialize Android PCM playback.")
        pcmSpeechPlayer = player
        pcmSpeechEngine = engine
        speaking = true
        try { conversational.onSpeakingStarted(android.os.SystemClock.elapsedRealtime()) } catch (_: Throwable) { }
        return player
    }

    /** Edge is online and purpose-consented in JS; native output remains the shared PCM player. */
    private fun startEdgeTtsSpeech(
        args: SpeakArgs,
        text: String,
        invoke: Invoke,
        streaming: Boolean = false,
    ) {
        activity.runOnUiThread {
            if (voicePluginDestroyed || activity.isFinishing || activity.isDestroyed) {
                invoke.resolve(result(false, "Edge TTS is unavailable because the app is closing."))
                return@runOnUiThread
            }
            if (!refreshEdgeTtsConsent()) {
                invoke.resolve(result(false, "Edge TTS requires confirmed secure consent before reply text can be sent."))
                return@runOnUiThread
            }
            val input = EdgeTtsSpeechQueue()
            if (!input.offer(text)) {
                invoke.resolve(result(false, "Edge TTS stream text is empty or exceeds the safe queue limit."))
                return@runOnUiThread
            }
            if (!streaming) input.finish()
            speechError = null
            speakGeneration++
            cancelEdgeTts()
            val generation = speakGeneration
            edgeTtsSpeechQueue = input
            pendingSpeak = null
            speaking = false
            pcmSpeechPlayer?.stop()
            pcmSpeechPlayer = null
            pcmSpeechEngine = null
            stopCurrentSpeech()
            val language = if (args.language == "fa" || args.language == "en") args.language else ttsLanguage
            ttsLanguage = language
            ttsLanguageStatus = "available"
            val voice = when {
                language == "en" || args.voice == "en-US-EmmaMultilingualNeural" -> "en-US-EmmaMultilingualNeural"
                args.voice == "fa-IR-FaridNeural" -> "fa-IR-FaridNeural"
                else -> "fa-IR-DilaraNeural"
            }
            WakeWordService.pauseForSpeech()

            val player = try {
                createPcmSpeechPlayer(generation, "edge")
            } catch (error: Throwable) {
                val message = error.message ?: "Could not initialize Android PCM playback."
                failSpeech(message)
                invoke.resolve(result(false, message))
                return@runOnUiThread
            }
            val worker = Thread({ runEdgeTtsSynthesis(input, voice, player, generation) }, "arvo-edge-tts").apply {
                isDaemon = true
            }
            synchronized(edgeTtsLock) { edgeTtsThread = worker }
            try {
                worker.start()
            } catch (error: Throwable) {
                val message = error.message ?: "Edge TTS could not start."
                failSpeech(message)
                invoke.resolve(result(false, message))
                return@runOnUiThread
            }
            invoke.resolve(result(true, "Edge TTS synthesis started"))
        }
    }

    private fun runEdgeTtsSynthesis(
        input: EdgeTtsSpeechQueue,
        voice: String,
        player: PcmSpeechPlayer,
        generation: Int,
    ) {
        // One TLS + WebSocket session for every sentence of this reply: the first sentence
        // pays the handshake, the rest reuse it (or take one opened while listening).
        val session = EdgeTtsWebSocket.takeWarmSession() ?: EdgeTtsWebSocket()
        try {
            var decodedBytes = 0
            var hadPlayableTurn = false
            while (true) {
                ensureEdgeSpeechCurrent(generation)
                val text = input.take() ?: break
                val turns = EdgeTtsText.split(text)
                    .flatMap { chunk -> EdgeTtsText.routeByVoice(chunk, voice) }
                    .map { it.copy(text = it.text.trim()) }
                    .filter { turn -> turn.text.any { it.isLetterOrDigit() } }
                if (turns.isEmpty()) continue
                for (turn in turns) {
                    hadPlayableTurn = true
                    ensureEdgeSpeechCurrent(generation)
                    if (!registerEdgeTtsClient(session, generation))
                        throw InterruptedException("Edge TTS was stopped before connecting.")
                    // Every request is one language/voice turn. The WebSocket session,
                    // player and output lease belong to the whole utterance, not a turn.
                    val prosody = if (turn.voice == ProsodyProfile.PERSIAN_VOICE) {
                        try { conversational.prosodyFor() } catch (_: Throwable) { null }
                    } else null
                    val mp3 = try {
                        session.synthesize(turn.text, turn.voice, {
                            generation == speakGeneration && !voicePluginDestroyed && edgeTtsConsentGranted
                        }, prosody)
                    } finally {
                        clearEdgeTtsClient(session)
                    }
                    ensureEdgeSpeechCurrent(generation)
                    val pauseLimiter = if (turn.text.contains(',') || turn.text.contains('،')) PcmPauseLimiter() else null
                    EdgeMp3Decoder.decode(mp3, {
                        generation == speakGeneration && !voicePluginDestroyed && edgeTtsConsentGranted
                    }) { pcm ->
                        val flowing = pauseLimiter?.process(pcm) ?: pcm
                        if (flowing.isNotEmpty()) {
                            enqueueEdgePcm(player, flowing, generation)
                            decodedBytes += flowing.size
                        }
                    }
                }
            }
            ensureEdgeSpeechCurrent(generation)
            if (decodedBytes == 0 && hadPlayableTurn) throw IllegalStateException("Edge TTS returned no playable audio.")
            if (!player.finish()) throw IllegalStateException("Android PCM playback stopped before Edge TTS finished.")
        } catch (error: Throwable) {
            if (generation == speakGeneration && !voicePluginDestroyed && edgeTtsConsentGranted) {
                val detail = error.message?.takeIf { it.isNotBlank() } ?: "The online speech service did not return playable audio."
                // Stop the producer, but let AudioTrack play every PCM frame already queued.
                // PcmSpeechPlayer publishes this error only after its written frames drain.
                player.finish("Edge TTS failed: $detail")
            }
        } finally {
            session.close()
            if (edgeTtsSpeechQueue === input) edgeTtsSpeechQueue = null
        }
    }

    /** Keep the same AudioTrack playing across sentences. A bounded PCM look-ahead
     * permits next-sentence network work before the previous audio drains. */
    private fun enqueueEdgePcm(player: PcmSpeechPlayer, pcm: ByteArray, generation: Int) {
        if (pcm.isEmpty()) return
        if (pcm.size % 2 != 0) throw IllegalStateException("Edge TTS returned an incomplete PCM frame.")
        var offset = 0
        while (offset < pcm.size) {
            ensureEdgeSpeechCurrent(generation)
            val length = minOf(12_000, pcm.size - offset)
            if (!player.enqueueBlocking(pcm.copyOfRange(offset, offset + length)))
                throw IllegalStateException("Android PCM playback stopped accepting Edge TTS audio.")
            offset += length
        }
    }

    private fun ensureEdgeSpeechCurrent(generation: Int) {
        if (generation != speakGeneration || voicePluginDestroyed || Thread.currentThread().isInterrupted)
            throw InterruptedException("Edge TTS was stopped.")
    }

    /** Jirius: set the TTS language ("fa"/"en") and reconfigure the engine. Reported by
     *  pollSpeaking, so the UI can warn when the engine has no Persian voice. */
    @Command
    fun setTtsLanguage(invoke: Invoke) {
        val args = invoke.parseArgs(TtsLanguageArgs::class.java)
        activity.runOnUiThread {
            ttsLanguage = if (args.language == "fa") "fa" else "en"
            configuredTtsLanguage = null
            if (ttsReady) configureTtsVoice()
            invoke.resolve(result(true, ttsLanguage))
        }
    }

    /** Start a native AudioTrack session for headerless 24 kHz mono PCM from Gemini TTS. */
    @Command
    fun beginPcmSpeech(invoke: Invoke) {
        val args = invoke.parseArgs(PcmSpeechBeginArgs::class.java)
        activity.runOnUiThread {
            speechError = null
            speakGeneration++
            cancelEdgeTts()
            val generation = speakGeneration
            pendingSpeak = null
            speaking = false
            pcmSpeechPlayer?.stop()
            pcmSpeechPlayer = null
            pcmSpeechEngine = null
            stopCurrentSpeech()
            if (args.language == "fa" || args.language == "en") ttsLanguage = args.language
            ttsLanguageStatus = "available"
            WakeWordService.pauseForSpeech()

            try {
                createPcmSpeechPlayer(generation, "gemini")
                invoke.resolve(result(true, "Gemini PCM playback started"))
            } catch (error: Throwable) {
                val message = error.message ?: "Could not initialize Android PCM playback."
                failSpeech(message)
                invoke.resolve(result(false, message))
            }
        }
    }

    /** Bounded chunk; the invoke resolves only after AudioTrack accepts it (back-pressure). */
    @Command
    fun writePcmSpeech(invoke: Invoke) {
        val args = invoke.parseArgs(PcmSpeechChunkArgs::class.java)
        val encoded = args.audioBase64
        if (encoded.isBlank() || encoded.length > 96 * 1024) {
            invoke.resolve(result(false, "PCM chunk is empty or too large."))
            return
        }
        val bytes = try {
            android.util.Base64.decode(encoded, android.util.Base64.NO_WRAP)
        } catch (_: Throwable) {
            invoke.resolve(result(false, "PCM chunk is not valid base64."))
            return
        }
        if (bytes.isEmpty() || bytes.size > 64 * 1024 || bytes.size % 2 != 0) {
            invoke.resolve(result(false, "PCM chunk must contain complete 16-bit frames."))
            return
        }
        val player = pcmSpeechPlayer
        if (player == null) {
            invoke.resolve(result(false, "PCM playback is not active."))
            return
        }
        val accepted = player.enqueue(bytes) { ok, message ->
            activity.runOnUiThread {
                invoke.resolve(result(ok, message ?: if (ok) "PCM chunk queued" else "PCM playback stopped."))
            }
        }
        if (!accepted) invoke.resolve(result(false, "PCM playback cannot accept this chunk."))
    }

    @Command
    fun finishPcmSpeech(invoke: Invoke) {
        val player = pcmSpeechPlayer
        if (player == null || !player.finish()) {
            invoke.resolve(result(false, "PCM playback is not accepting a final chunk."))
        } else {
            invoke.resolve(result(true, "PCM stream finished"))
        }
    }

    @Command
    fun stopSpeaking(invoke: Invoke) {
        activity.runOnUiThread {
            cancelSpeech { invoke.resolve(result(true, "stopped")) }
        }
    }

    /** Polled by JS (same reliable request/response pattern as pollWakeWord) so the
     *  "speaking" HUD state — and anything gated on it, like the phone-control STOP
     *  banner — tracks real TTS completion instead of an estimated duration. */
    @Command
    fun pollSpeaking(invoke: Invoke) {
        // Also the moment the built-in voice is loaded for the first time, so it is ready before
        // the user's first question rather than after it.
        ensureEmbedded()
        invoke.resolve(
            JSObject().apply {
                put("speaking", speaking)
                put("tts_language", ttsLanguage)
                put("tts_language_status", ttsLanguageStatus)
                put("tts_engine", if (pcmSpeechPlayer != null) (pcmSpeechEngine ?: "gemini") else if (embeddedReady()) "embedded" else if (tts != null) "system" else "none")
                speechError?.let { put("tts_error", it) }
            },
        )
    }

    @Command
    fun startGestureRecognition(invoke: Invoke) {
        val options = invoke.parseArgs(GestureStartArgs::class.java)
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed || !activity.hasWindowFocus()) {
                invoke.resolve(result(false, "Open NEX to start the gesture camera."))
                return@runOnUiThread
            }
            if (ContextCompat.checkSelfPermission(activity, android.Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(activity, arrayOf(android.Manifest.permission.CAMERA), 103)
                invoke.resolve(result(false, "Grant camera permission, then tap Start camera again."))
                return@runOnUiThread
            }
            if (!Settings.canDrawOverlays(activity)) {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${activity.packageName}")))
                invoke.resolve(result(false, "Allow display over other apps, then tap Start camera again."))
                return@runOnUiThread
            }
            if (!GestureCameraService.prepareStart()) {
                invoke.resolve(result(true, "Gesture camera is already starting or running."))
                return@runOnUiThread
            }
            try {
                ContextCompat.startForegroundService(activity,
                    Intent(activity, GestureCameraService::class.java).setAction(GestureCameraService.ACTION_START)
                        .putExtra("holdMs", options.holdMs.coerceIn(200, 2000))
                        .putExtra("releaseMs", options.releaseMs.coerceIn(200, 1500))
                        .putExtra("confidence", if (options.confidence.isFinite()) options.confidence.coerceIn(0.65f, 0.98f) else 0.8f))
                invoke.resolve(result(true, "Starting gesture camera..."))
            } catch (_: Exception) {
                GestureCameraService.failedStart()
                invoke.resolve(result(false, GestureCameraService.state.summary))
            }
        }
    }

    @Command
    fun stopGestureRecognition(invoke: Invoke) {
        activity.stopService(Intent(activity, GestureCameraService::class.java))
        invoke.resolve(result(true, "Camera stop requested."))
    }

    @Command
    fun pollGestureRecognition(invoke: Invoke) {
        val state = GestureCameraService.state
        invoke.resolve(JSObject().apply {
            put("foreground", !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus())
            put("running", state.running)
            put("starting", state.starting)
            put("seq", state.seq)
            put("gesture", state.gesture)
            put("detectedAt", state.detectedAt)
            put("summary", state.summary)
            put("frame", if (state.observedAt > 0) JSObject().apply {
                put("seq", state.frameSeq)
                put("observedAt", state.observedAt)
                put("pose", state.pose)
                put("score", state.score)
                put("runnerUpScore", state.runnerUpScore)
                put("handCount", state.handCount)
                put("landmarks", JSArray().apply {
                    state.landmarks.forEach { point ->
                        put(JSArray().apply { point.forEach { put(it) } })
                    }
                })
            } else JSONObject.NULL)
        })
    }

    @Command
    fun takeGesturePhoto(invoke: Invoke) {
        GestureCameraService.takePhoto { ok, summary -> invoke.resolve(result(ok, summary)) }
    }

    /** Wait for Android's actual runtime permission result before recording. */
    @Command
    fun ensureMicrophonePermission(invoke: Invoke) {
        activity.runOnUiThread {
            if (ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) {
                invoke.resolve(result(true, "Microphone permission granted."))
            } else {
                requestPermissionForAlias("microphone", invoke, "microphonePermissionResult")
            }
        }
    }

    @PermissionCallback
    fun microphonePermissionResult(invoke: Invoke) {
        val granted = ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        // Tauri caches DENIED when Android reports no rationale. That can also
        // follow a dismissed dialog, so do not claim permanent denial as a fact.
        val mayBeBlocked = !granted && getPermissionState("microphone") == PermissionState.DENIED
        invoke.resolve(result(granted, microphonePermissionSummary(granted, mayBeBlocked)))
    }

    @Command
    fun startWakeWord(invoke: Invoke) {
        // Bind the live UI context before the native service can start its wake/STT chain.
        val args = invoke.parseArgs(WakeWordStartArgs::class.java)
        args.captureActive?.let {
            activity.runOnUiThread {
                var releaseCount = 0
                var releaseOutcome = LeaseOutcome.OK
                val requestedAt = android.os.SystemClock.elapsedRealtime()
                if (it) {
                    val focusGranted = try { getSpeechAudioSession().beginConversation() } catch (_: Exception) { false }
                    if (!focusGranted) {
                        WakeWordService.emitLeaseEvent("CAPTURE_LEASE_ACQUIRE", "error", "microphone_busy", captureLeases.count())
                        invoke.resolve(result(false, "Android audio focus was not granted for the conversation."))
                        return@runOnUiThread
                    }
                    val (count, outcome) = captureLeases.acquire()
                    WakeWordService.emitLeaseEvent("CAPTURE_LEASE_ACQUIRE", "success", outcome.reason, count)
                } else {
                    // The request is counted now; the matching event is emitted when the service actually releases.
                    val (count, outcome) = captureLeases.release()
                    releaseCount = count
                    releaseOutcome = outcome
                }
                WakeWordService.setCaptureActive(it) {
                    if (!it) {
                        nativeSpeech.releaseConversationLease()
                        speechAudioSession?.endConversation()
                        val lagMs = android.os.SystemClock.elapsedRealtime() - requestedAt
                        WakeWordService.emitLeaseEvent(
                            "CAPTURE_LEASE_RELEASE",
                            if (releaseOutcome == LeaseOutcome.NOT_HELD) "error" else "success",
                            releaseOutcome.reason, releaseCount, lagMs,
                        )
                    }
                    invoke.resolve(result(true, "Wake AudioRecord released; voice lease updated"))
                }
            }
            return
        }
        if (args.resetUserStop) WakeWordService.clearUserStop()
        if (WakeWordService.isStoppedByUser) {
            invoke.resolve(result(false, "Wake-word listening was stopped from its notification. Open NEX to resume it."))
            return
        }
        if (WakeWordService.isPausedForSpeech) {
            invoke.resolve(result(true, "wake word pauses while NEX speaks"))
            return
        }
        if (androidx.core.content.ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            invoke.resolve(result(false, "اجازهٔ میکروفن لازم است؛ تنظیمات Android را بررسی کنید. Microphone permission is required; check Android settings."))
            return
        }

        // (Re)bind the detection callback on EVERY call — including the "already
        // listening" path below. The WebView reloads several times at startup, and each
        // reload replaces the JS "wake-detected" listener with a fresh one; if we only
        // bound this on the first (soon-discarded) page context, detections would fire
        // natively but never reach the live page. `trigger`/`hasListener` resolve against
        // this Activity-scoped plugin's CURRENT listener registry, so rebinding here keeps
        // the event routed to whatever context is live now. We trigger unconditionally
        // (no hasListener gate — a stale/dead channel just no-ops) so a mis-reported
        // hasListener can't silently swallow the wake. Set BEFORE launch() since
        // startForegroundService() returns before the first detection can race in.
        //
        // A detection ALSO goes out on "wake-entry": the JS wake listener
        // (brain/platform/wakeword.ts -> addPluginListener("phone", "wake-entry")) reacts by
        // polling the durable handoff at once instead of waiting for its next timer tick,
        // which Android may throttle while the WebView is hidden — so a wake on the lock
        // screen opens the Android recognizer without a tap. The event is only an
        // accelerator: poll_wake_word stays the source of truth (CLAUDE.md rule 4), so a
        // dropped channel loses nothing. "wake-detected" is kept for older callers.
        WakeWordService.onDetected = {
            android.util.Log.i(
                "JarvisWW",
                "wake-detected → JS (hasListener=${hasListener("wake-detected")}, wake-entry=${hasListener("wake-entry")})",
            )
            trigger("wake-detected", JSObject())
            // WakeWordService already called AssistInbox.surfaceForWake and publishWakeEntry
            // before this callback; MainActivity.takeWakeAndLightScreen brings the task up
            // and holds a bounded KEEP_SCREEN_ON lease for the entry.
            try {
                trigger("wake-entry", JSObject())
            } catch (e: RuntimeException) {
                android.util.Log.w("JarvisWW", "wake-entry trigger failed: ${e.message}")
            }
        }

        if (WakeWordService.isListening) {
            invoke.resolve(result(true, "already listening for Hey Jarvis"))
            return
        }
        if (WakeWordService.hasManager) {
            val reason = WakeWordService.currentError
                ?: "The wake service is recovering microphone access; it will retry shortly."
            invoke.resolve(result(false, reason))
            return
        }

        // Android 14/15 while-in-use microphone rules: create a new FGS only
        // from a visible Activity. An already running native service above is
        // left untouched when Home, another app or screen-off hides this WebView.
        val visible = (activity as? androidx.lifecycle.LifecycleOwner)?.lifecycle?.currentState
            ?.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED) == true
        if (!visible) {
            invoke.resolve(result(false, "برای شروع بیدارباش، نکس را باز کنید؛ Android شروع میکروفون تازه از پس‌زمینه را محدود می‌کند."))
            return
        }

        // Resolve from a CALLBACK the service fires once it actually knows success/
        // failure — NOT by blocking this thread waiting for it. Service lifecycle
        // callbacks (onCreate/onStartCommand) run on the main thread; an earlier
        // version of this polled with Thread.sleep() here, which — if this @Command
        // handler ALSO runs on the main thread — deadlocks outright: the service can
        // never reach onCreate() while the thread it needs is asleep waiting for
        // onCreate() to have already happened. Confirmed live: that version silently
        // failed every single time (no native log line even reached, so the JS retry
        // never had a chance).
        val resolved = java.util.concurrent.atomic.AtomicBoolean(false)
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        fun finish(ok: Boolean, reason: String?) {
            if (!resolved.compareAndSet(false, true)) return
            if (ok) {
                invoke.resolve(result(true, "listening for Hey Jarvis"))
                return
            }
            // Only blame "microphone access" when the failure actually looks like a
            // permission/hardware access problem — the OS permission check above
            // already passed, so a generic engine/asset failure calling this a
            // permission issue every time was misleading (and reported wrongly on
            // every launch even for users who'd already granted the mic).
            val looksLikePermission = reason != null &&
                Regex("permission|denied|securityexception|audiorecord", RegexOption.IGNORE_CASE)
                    .containsMatchIn(reason)
            val summary = when {
                looksLikePermission -> "Could not start wake word — allow microphone access for NEX."
                reason != null -> "Could not start wake word: $reason"
                else -> "Could not start wake word."
            }
            invoke.resolve(result(false, summary))
        }
        WakeWordService.onStartResult = { ok, reason -> handler.post { finish(ok, reason) } }
        // Safety net: if onStartResult somehow never fires (an unexpected service
        // failure before onStartCommand runs), don't leave the JS promise hanging.
        handler.postDelayed({ finish(false, WakeWordService.lastError) }, 3000)

        try {
            WakeWordService.launch(activity.applicationContext)
        } catch (error: RuntimeException) {
            WakeWordService.onStartResult = null
            finish(false, error.message ?: "Android refused the microphone foreground service")
        }
    }

    @Command
    fun stopWakeWord(invoke: Invoke) {
        WakeWordService.onDetected = null
        WakeWordService.clearPendingWake()
        WakeWordService.shutdown(activity.applicationContext)
        invoke.resolve(result(true, "wake word stopped"))
    }

    /** Reliable, poll-based delivery of wake detections + engine liveness. The JS wake
     *  listener polls this ~3×/s instead of relying on the Tauri event/Channel bridge,
     *  which drops callbacks on this device during the WebView's startup reloads (so
     *  `trigger("wake-detected")` never reached the live page). `seq` is a monotonic
     *  detection counter; `listening` lets JS restart the engine if it ever dies. */
    @Command
    fun wakeDebugTrace(invoke: Invoke) {
        // Legacy best-effort trace compatibility only; the single user-facing
        // diagnostic channel is the sanitized voice-pipeline event stream.
        try { invoke.parseArgs(WakeDebugTraceArgs::class.java) } catch (_: Throwable) { }
        invoke.resolve(result(true, "diagnostic accepted"))
    }

    @Command
    fun pollWakeWord(invoke: Invoke) {
        val control = invoke.parseArgs(WakeTurnControlArgs::class.java)
        when (control.action) {
            "clip_received" -> {
                val accepted = WakeWordService.acknowledgeClip(control.seq)
                WakeWordService.emitDiagnostic(
                    if (accepted) "CLIP_RECEIPT_ACK_OK" else "CLIP_RECEIPT_ACK_ERROR",
                    control.seq,
                    if (accepted) "success" else "error",
                    if (accepted) "none" else "receipt_rejected",
                )
                invoke.resolve(result(accepted, "clip receipt accepted"))
                return
            }
            "turn_complete" -> {
                val won = WakeWordService.completeWakeTurn(control.seq, control.outcome, control.deferRearm)
                WakeWordService.emitDiagnostic(
                    if (won) "TURN_COMPLETE_ACK_OK" else "TURN_COMPLETE_ACK_ERROR",
                    control.seq,
                    if (won) "success" else "error",
                    if (won) "none" else "turn_ack_rejected",
                )
                invoke.resolve(result(won, if (won) "wake turn completed" else "stale or duplicate wake turn completion"))
                return
            }
        }
        val res = JSObject()
        val seq = WakeWordService.wakeSeq.get()
        WakeWordService.debugPluginPoll(seq)
        res.put("seq", seq)
        res.put("listening", WakeWordService.isListening)
        res.put("pending", WakeWordService.isWakePending(seq))
        res.put("stoppedByUser", WakeWordService.isStoppedByUser)
        res.put("pausedForSpeech", WakeWordService.isPausedForSpeech)
        res.put("nativeHandoff", WakeWordService.nativeHandoff)
        // Native teardown clears pendingNativeSpeechId immediately. Preserve one completed
        // wake result for this poll so a dropped Tauri event still has a durable JS fallback.
        val completedWake = completedNativeWakeState
        if (completedWake != null) {
            res.put("nativeSpeech", completedWake)
            completedNativeWakeState = null
        } else {
            pendingNativeSpeechId?.takeIf { it.startsWith("wake-") }?.let { wakeId ->
                val startError = directWakeSpeechError
                res.put("nativeSpeech", (if (startError == null) nativeSpeech.state(wakeId) else JSObject().apply {
                    put("id", wakeId); put("ok", false); put("done", true); put("text", ""); put("partial", ""); put("error", startError)
                }).apply { put("seq", seq) })
            }
        }
        // Poll is read-only: a lost response must not consume this sequence's clip.
        // The clip remains available until matching TURN_COMPLETE/cancel/service stop.
        val preRoll = WakeWordService.takePreRoll(seq)
        WakeWordService.debugPluginClip(seq, preRoll != null)
        preRoll?.let {
            res.put("preRoll", it.wavBase64)
            res.put("speech", it.speech)
        }
        invoke.resolve(res)
    }

    // ── Cross-app floating STOP overlay ──────────────────────────────────────────
    // JS shows/hides this whenever a phone_task is running or NEX is speaking
    // (mirrors the in-app banner's own condition) so there's an escape hatch even
    // while some OTHER app is in the foreground and the NEX HUD itself isn't
    // on screen to show its own banner.

    // The cross-app STOP can be drawn two ways. When the accessibility service is
    // running (phone-control users) it draws a TYPE_ACCESSIBILITY_OVERLAY for free —
    // no extra permission. Voice-only users never enable accessibility, so the
    // overlay used to silently no-op for them (the reported "STOP only shows on the
    // NEX screen" bug — only the in-app React banner remained). For that case we
    // fall back to a TYPE_APPLICATION_OVERLAY, which needs the "draw over other apps"
    // (SYSTEM_ALERT_WINDOW) grant. Both paths feed the SAME stopTapSeq counter, so
    // pollStopOverlay below is unchanged regardless of which one is showing.
    private var appOverlayView: View? = null

    private fun canDrawOverlays(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(activity)

    /** Draw the STOP button as an app overlay (no accessibility service). Returns
     *  false if the "draw over other apps" permission hasn't been granted. */
    private fun showAppStopOverlay(): Boolean {
        if (!canDrawOverlays()) return false
        if (appOverlayView != null) return true
        return try {
            val ctx = activity.applicationContext
            fun dp(v: Int) = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), ctx.resources.displayMetrics).toInt()
            val size = dp(48)
            val view = TextView(ctx).apply {
                text = "⏹"  // ⏹
                setTextColor(Color.WHITE)
                textSize = 18f
                gravity = Gravity.CENTER
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(Color.parseColor("#E5384D"))
                }
                elevation = dp(6).toFloat()
                setOnClickListener {
                    // Same counter the a11y overlay bumps → JS poll reacts identically.
                    JarvisAccessibilityService.stopTapSeq.incrementAndGet()
                    isEnabled = false
                    alpha = 0.5f
                }
            }
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else
                @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
            val params = WindowManager.LayoutParams(
                size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.END
                x = dp(8)
                y = dp(160)
            }
            val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.addView(view, params)
            appOverlayView = view
            true
        } catch (e: Exception) {
            android.util.Log.w("JarvisA11y", "showAppStopOverlay failed: ${e.message}")
            false
        }
    }

    private fun hideAppStopOverlay() {
        val view = appOverlayView ?: return
        appOverlayView = null
        try {
            val wm = activity.applicationContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.removeView(view)
        } catch (_: Exception) {
        }
    }

    @Command
    fun showStopOverlay(invoke: Invoke) {
        // Prefer the accessibility overlay (free, no permission). Fall back to an app
        // overlay so the STOP still appears over other apps for voice-only users.
        val svc = service()
        if (svc != null) {
            svc.showStopOverlay()
            invoke.resolve(result(true, "overlay shown (accessibility)"))
            return
        }
        if (showAppStopOverlay()) {
            invoke.resolve(result(true, "overlay shown (app)"))
            return
        }
        // Neither path is available → tell JS a permission is needed so it can ask.
        invoke.resolve(JSObject().apply {
            put("ok", false)
            put("needsPermission", true)
            put("summary", "Allow “draw over other apps” so the STOP button can show while you're in another app.")
        })
    }

    @Command
    fun hideStopOverlay(invoke: Invoke) {
        // A delayed WebView update must not remove a native run's emergency stop.
        if (NativeOperator.isRunning()) {
            invoke.resolve(result(true, "overlay retained for the active phone task"))
            return
        }
        service()?.hideStopOverlay()
        hideAppStopOverlay()
        invoke.resolve(result(true, "overlay hidden"))
    }

    /** Polled by JS (same pattern as pollWakeWord) while the overlay is visible. */
    @Command
    fun pollStopOverlay(invoke: Invoke) {
        invoke.resolve(JSObject().apply {
            put("seq", JarvisAccessibilityService.stopTapSeq.get())
            put("visible", service()?.stopOverlayRect() != null || appOverlayView != null)
        })
    }

    // ── Timed routines: native alarm → notification → tap (RoutineAlarms.kt) ──

    /** JS hands over every timed routine whenever the list changes. The reply says what
     *  the phone can actually do, so JS never promises a notification it can't post. */
    @Command
    fun scheduleRoutines(invoke: Invoke) {
        val args = invoke.parseArgs(ScheduleRoutinesArgs::class.java)
        try {
            val s = RoutineAlarms.sync(activity.applicationContext, args.routinesJson)
            invoke.resolve(result(true, "${s.count} timed routine(s) scheduled.").apply {
                put("exact", s.exact)
                put("notifications", s.notifications)
                put("nextAt", s.nextAt)
            })
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't schedule routines: ${e.message}"))
        }
    }

    /** Polled by JS (same pattern as pollWakeWord): the last routine notification tapped. */
    @Command
    fun pollRoutineTap(invoke: Invoke) {
        val t = RoutineAlarms.tap
        invoke.resolve(JSObject().apply {
            put("seq", t.seq)
            put("name", t.name)
            put("date", t.date)
        })
    }

    /** Open the system "draw over other apps" screen for NEX so the user can grant
     *  it. There's no runtime-prompt for SYSTEM_ALERT_WINDOW — it's a settings toggle. */
    @Command
    fun requestOverlayPermission(invoke: Invoke) {
        if (canDrawOverlays()) {
            invoke.resolve(result(true, "already granted"))
            return
        }
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:${activity.packageName}"),
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            activity.startActivity(intent)
            invoke.resolve(result(true, "settings opened"))
        } catch (e: Exception) {
            invoke.resolve(result(false, "Couldn't open the overlay-permission screen: ${e.message}"))
        }
    }

    override fun onDestroy() {
        if (currentPlugin === this) {
            currentPlugin = null
            if (currentActivity === activity) currentActivity = null
        }
        WakeWordService.onDetected = null
        audioCapture.destroy()
        val releaseDetachedCapture = WakeWordService.detachedClientCleanup()
        activity.runOnUiThread { pendingNativeSpeechId = null; nativeSpeech.destroy() }
        AppUpdates.listener = null
        voicePluginDestroyed = true
        edgeTtsConsentGranted = false
        cancelSpeech { releaseDetachedCapture() }
        // Stop any in-flight speech when the app is closed/swiped away. Without this,
        // a reply already handed to the system TextToSpeech service keeps playing out
        // loud after the app is gone (the user had to force-stop to silence it) — the
        // utterance lives in the separate TTS process, not ours, so only an explicit
        // stop()/shutdown() ends it.
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        // Closing the plugin is a complete conversation exit; release any retained focus.
        speechAudioSession?.endConversation()
        // Embedded and streamed voices own their own AudioTrack and worker threads.
        // cancelSpeech's independent reaper waits for streamed workers before reopening wake word.
        speechAudioSession = null
        try { if (conversationalLazy.isInitialized()) conversational.shutdown() } catch (_: Throwable) { }
        synchronized(this) {
            try {
                embedded?.shutdown()
            } catch (_: Exception) {
            }
            embedded = null
        }
        tts = null
        ttsReady = false
        ttsInitializationFinished = false
        pendingSpeak = null
        systemAdvance = null
        systemUtteranceId = null
        speaking = false
        hideAppStopOverlay()  // don't leak the app-overlay window if we drew one
        autonomyScope.cancel()
        // Deliberately does NOT stop WakeWordService here — the whole point of a
        // foreground service is that "Hey Jarvis" keeps listening after the
        // Activity/plugin is gone (app backgrounded, screen locked). Only an
        // explicit stopWakeWord (the toggle) or the OS itself should end it.
        super.onDestroy()
    }

    /**
     * Live device stats for the HUD gauges (CPU/RAM/storage/battery). Every
     * section is independently guarded — this used to let a single subsystem
     * throw (e.g. an OEM quirk in BatteryManager/ActivityManager on a specific
     * device) take down the ENTIRE call before `invoke.resolve` ever ran, which
     * left the JS side's `fetchNativeStats()` seeing a permanent rejection and
     * every gauge frozen at its default forever ("dead dials") with no visible
     * error anywhere. Now a failing section just omits its fields; the rest of
     * the panel still updates.
     */
    private var pendingNativeSpeechId: String? = null
    /** Diagnostic count of capture-lease requests from JS (NEX-M7-05). Does not control the microphone. */
    private val captureLeases = CaptureLeaseCounter()

    private val audioCapture by lazy {
        NativeAudioCapture(onFinished = { id: String, error: String, hasSpeech: Boolean, audio: ByteArray? ->
            android.util.Log.i("NexAudioCapture", "capture finished id=$id speech=$hasSpeech error=${error.isNotEmpty()}")
            android.os.Handler(android.os.Looper.getMainLooper()).post { WakeWordService.resumeAfterSpeech() }
        }, emit = { stage, id, status, reason, durationMs, bytes ->
            WakeWordService.emitCaptureEvent(stage, id, status, reason, durationMs, bytes)
        })
    }
    @Volatile private var nativeSpeechWebView: WebView? = null
    private fun safeNativeSpeechResult(text: String, seq: Int, sessionId: String) {
        try {
            val quoted = JSONObject.quote(text)
            val quotedId = JSONObject.quote(sessionId)
            nativeSpeechWebView?.post {
                try { nativeSpeechWebView?.evaluateJavascript("window.dispatchEvent(new CustomEvent('native-speech-result',{detail:{text:$quoted,seq:$seq,id:$quotedId}}))", null) }
                catch (_: RuntimeException) { }
            }
        } catch (_: RuntimeException) { }
    }
    @Volatile private var completedNativeWakeState: JSObject? = null
    private var directWakeSpeechError: String? = null
    private val nativeSpeech by lazy {
        NativeSpeechSession(
            activity,
            partial = { state ->
                trigger("native-speech-partial", state)
                val interimText = state.optString("partial")
                if (interimText.isNotBlank()) trigger("nex:stt_interim", JSObject().apply { put("interimText", interimText) })
            },
            onRms = { rmsdB ->
                try { trigger("nex:audio_level", JSObject().apply { put("rms", rmsdB.toDouble()) }) }
                catch (_: RuntimeException) { }
            },
            onReady = { state ->
                if (pendingNativeSpeechId?.startsWith("wake-") == true) {
                    WakeWordService.nativeSpeechStarted()
                }
                try { trigger("native-speech-ready", state) } catch (_: RuntimeException) { }
            },
            onFinish = { state ->
                val sessionId = state.optString("id")
                if (sessionId.startsWith("wake-")) {
                    val seq = sessionId.removePrefix("wake-").toIntOrNull() ?: WakeWordService.wakeSeq.get()
                    state.put("seq", seq)
                    // Keep a detached final snapshot before clearing the live session id:
                    // event delivery is immediate; pollWakeWord can still recover a dropped event.
                    completedNativeWakeState = JSObject().apply {
                        put("id", sessionId); put("seq", seq); put("ok", state.optBoolean("ok"))
                        put("done", true); put("text", state.optString("text")); put("partial", state.optString("partial"))
                        put("listening", false); put("error", state.optString("error"))
                    }
                    // The STT ownership lease is already released by dispose() before onFinish.
                }
                pendingNativeSpeechId = null
                directWakeSpeechError = null
                if (sessionId.startsWith("wake-")) {
                    WakeWordService.nativeSpeechFinished()
                    // Every terminal recognizer outcome (including network, audio and
                    // timeout failures) explicitly requests re-arm. The service's capture,
                    // speech and lease guards defer it when JS still owns an active turn.
                    try { WakeWordService.resumeAfterSpeech() } catch (failure: Throwable) {
                        android.util.Log.e("PhonePlugin", "wake re-arm request after STT failed", failure)
                    }
                } else {
                    WakeWordService.consumeHandoff()
                    // Manual/abort/error completions use the same guarded release path;
                    // an active capture lease makes the service defer the actual re-arm.
                    try { WakeWordService.resumeAfterSpeech() } catch (failure: Throwable) {
                        android.util.Log.e("PhonePlugin", "wake re-arm request after native STT ended", failure)
                    }
                }
                try { trigger("native-speech-finished", state) } catch (_: RuntimeException) { }
                val finalText = state.optString("text").trim()
                if (finalText.isNotEmpty()) {
                    try { trigger("nex:stt_final", JSObject().apply { put("finalText", finalText) }) }
                    catch (_: RuntimeException) { }

                    val sessionId = state.optString("id")
                    val payload = JSObject().apply {
                        put("text", finalText); put("seq", state.optInt("seq")); put("id", sessionId)
                    }
                    try { trigger("native-speech-result", payload) } catch (_: RuntimeException) { }
                    safeNativeSpeechResult(finalText, state.optInt("seq"), sessionId)
                }
            },
        )
    }

    /** Resolve an Invoke with a plain map (the pure builders in CompanionBridge). */
    private fun resolveMap(invoke: Invoke, data: Map<String, Any?>) {
        invoke.resolve(JSObject().apply { data.forEach { (key, value) -> put(key, value) } })
    }

    /**
     * Pillar 1 + 2 bridge: the conversational engine.
     *   observe  – read the user's last words (emotion/prosody), returns the reading + cue.
     *   remember – persist a compact fact/preference/summary in the local Room memory.
     *   context  – return the compact memory block to inject into the model note.
     *   state    – current conversation state and thermal tier (policy).
     *   turn     – drive the turn-taking machine ("wake", "speech_start", "speech_end",
     *              "speak_start", "speak_finished", "barge_in").
     *   barge    – start/stop the native barge-in monitor while NEX speaks.
     */
    @Command
    fun companion(invoke: Invoke) {
        val args = invoke.parseArgs(CompanionArgs::class.java)
        val kind = CompanionBridge.kind(args.kind)
        when (args.action) {
            "observe" -> {
                val reading = conversational.observeUserText(args.text.take(2_000))
                conversational.onSpeechEnded(android.os.SystemClock.elapsedRealtime())
                resolveMap(invoke, CompanionBridge.observe(reading, conversational.prosodyFor(), conversational.conversationalPromptNote()))
            }
            "remember" -> launchCommand(invoke) {
                val ok = conversational.remember(args.text.take(400), kind)
                resolveMap(invoke, CompanionBridge.remember(ok))
            }
            "context" -> launchCommand(invoke) {
                val block = conversational.memoryContext(args.text.take(2_000))
                resolveMap(invoke, CompanionBridge.context(block))
            }
            "state" -> {
                val reply = CompanionBridge.state(
                    conversational.state,
                    conversational.conversationActive,
                    conversational.thermalReading(),
                    conversational.policy(),
                ).toMutableMap()
                reply["bargeCount"] = conversational.bargeCount
                reply["bargePending"] = conversational.bargePending(android.os.SystemClock.elapsedRealtime())
                resolveMap(invoke, reply)
            }
            "turn" -> {
                val now = android.os.SystemClock.elapsedRealtime()
                val state: ConversationState = when (args.text) {
                    "wake" -> conversational.onWakeOrTap(now)
                    "speech_start" -> conversational.onSpeechStarted(now)
                    "speech_end" -> conversational.onSpeechEnded(now)
                    "speak_start" -> conversational.onSpeakingStarted(now)
                    "speak_finished" -> conversational.onSpeakingFinished(now)
                    "barge_in" -> conversational.onBargeIn(now)
                    "barge_clear" -> { conversational.clearBarge(); conversational.state }
                    else -> conversational.state
                }
                resolveMap(invoke, CompanionBridge.turn(state, conversational.awaitingExpired(now)))
            }
            "barge" -> {
                if (args.text == "stop") {
                    conversational.stopBargeIn()
                    resolveMap(invoke, CompanionBridge.barge(false))
                } else {
                    val started = conversational.startBargeIn(
                        onBarge = { trigger("companion-barge-in", JSObject()) },
                        onSpeechStarted = { trigger("companion-speech-start", JSObject()) },
                        onSpeechEnded = { trigger("companion-speech-end", JSObject()) },
                        onError = { message -> trigger("companion-barge-error", JSObject().apply { put("message", message) }) },
                    )
                    resolveMap(invoke, CompanionBridge.barge(started))
                }
            }
            else -> resolveMap(invoke, CompanionBridge.error("Unknown companion action."))
        }
    }

    /** Shared session initialization used after mic-release acknowledgement by both
     *  the manual command and the direct native wake callback. Main looper only. */
    private fun startNativeSpeechSession(requestId: String, language: String, pcm: ByteArray?, followUp: Boolean = false) {
        check(android.os.Looper.myLooper() == android.os.Looper.getMainLooper())
        check(!voicePluginDestroyed) { "Voice plugin closed" }
        check(secureSecrets.get("cloudAudioConsentAndroid") == "audio-transcription-v1") {
            "اجازهٔ جداگانهٔ Android Native را در تنظیمات صدا فعال کنید."
        }
        val provider = secureSecrets.get("cloudAudioProvider")
        check(provider == "android" || provider == "groq" || provider == "google") {
            "مقصد تشخیص گفتار تغییر کرده است."
        }
        check(ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            "مجوز میکروفون لازم است."
        }
        NativeSpeechPolicy.validateId(requestId)
        nativeSpeech.start(requestId, language, pcm, followUp)
    }

    /** Main-looper-only native wake entry. No JS/Tauri request is needed to start. */
    private fun startNativeSpeechDirectOnMain(liveActivity: Activity) {
        check(android.os.Looper.myLooper() == android.os.Looper.getMainLooper())
        try {
            check(!liveActivity.isFinishing && !liveActivity.isDestroyed) {
                "Foreground voice Activity is no longer available."
            }
            val previousId = pendingNativeSpeechId
            check(previousId == null || previousId.startsWith("wake-") && nativeSpeech.state(previousId).optBoolean("done")) {
                "Native microphone handoff already pending"
            }
            val id = "wake-${WakeWordService.wakeSeq.get()}"
            directWakeSpeechError = null
            // Janam's MediaPlayer completion callback is the only caller of this path.
            // Let Android's external SpeechRecognizer service manage audio focus itself.
            // The manager job joined and released AudioRecord before this callback; the shared
            // initializer acquires NativeSpeechSession's arbiter lease before startListening.
            startNativeSpeechSession(id, "fa", null)
            pendingNativeSpeechId = id
        } catch (error: Exception) {
            val message = error.message ?: "Android STT unavailable"
            val failedId = "wake-${WakeWordService.wakeSeq.get()}"
            val seq = failedId.removePrefix("wake-").toIntOrNull() ?: WakeWordService.wakeSeq.get()
            val failedState = JSObject().apply {
                put("id", failedId); put("seq", seq); put("ok", false); put("done", true)
                put("text", ""); put("partial", ""); put("listening", false); put("error", message)
            }
            completedNativeWakeState = failedState
            pendingNativeSpeechId = null
            directWakeSpeechError = null
            WakeWordService.nativeSpeechFinished()
            try { trigger("native-speech-finished", failedState) } catch (_: RuntimeException) { }
            android.util.Log.e("PhonePlugin", "DIRECT_WAKE_STT_START_FAILED: $message", error)
        }
    }

    private fun captureResponse(values: Map<String, Any>): JSObject = JSObject().apply {
        values.forEach { (key, value) -> put(key, value) }
    }

    /** Starts the independent PCM path only after the wake AudioRecord has fully released. */
    @Command
    fun startCapture(invoke: Invoke) {
        val args = invoke.parseArgs(AudioCaptureArgs::class.java)
        activity.runOnUiThread {
            try {
                NativeSpeechPolicy.validateId(args.id)
                check(ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    "مجوز میکروفون لازم است."
                }
                WakeWordService.pauseForSpeech {
                    autonomyScope.launch {
                        try {
                            // Clock bridge (NEX-M7-05): sampled inside the JS invoke bracket.
                            val reply = audioCapture.start(args.id, source = captureSourceLabel(args.source))
                            invoke.resolve(captureResponse(reply + mapOf("elapsedRealtimeNanos" to android.os.SystemClock.elapsedRealtimeNanos())))
                        } catch (error: Exception) { invoke.reject(error.message ?: "AudioRecord capture could not start.") }
                    }
                }
            } catch (error: Exception) { invoke.reject(error.message ?: "AudioRecord capture could not start.") }
        }
    }

    @Command
    fun pollCapture(invoke: Invoke) {
        val args = invoke.parseArgs(AudioCaptureArgs::class.java)
        try { invoke.resolve(captureResponse(audioCapture.poll(args.id))) }
        catch (error: Exception) { invoke.reject(error.message ?: "AudioRecord capture status unavailable.") }
    }

    @Command
    fun stopCapture(invoke: Invoke) {
        val args = invoke.parseArgs(AudioCaptureArgs::class.java)
        autonomyScope.launch {
            try { invoke.resolve(captureResponse(audioCapture.stop(args.id))) }
            catch (error: Exception) { invoke.reject(error.message ?: "AudioRecord capture could not stop.") }
        }
    }

    @Command
    fun cancelCapture(invoke: Invoke) {
        val args = invoke.parseArgs(AudioCaptureArgs::class.java)
        autonomyScope.launch {
            try { invoke.resolve(captureResponse(audioCapture.cancel(args.id))) }
            catch (error: Exception) { invoke.reject(error.message ?: "AudioRecord capture could not cancel.") }
        }
    }

    @Command
    fun nativeSpeech(invoke: Invoke) {
        val args = invoke.parseArgs(NativeSpeechArgs::class.java)
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            try {
                // Wake-word handoff uses this same command as the manual mic button. The
                // service has already stopped AudioRecord and paused its manager; this
                // Activity-scoped command is now the sole owner that opens SpeechRecognizer.
                if (args.action == "start" || args.action == "audio") {
                    check(secureSecrets.get("cloudAudioConsentAndroid") == "audio-transcription-v1") {
                        "اجازهٔ جداگانهٔ Android Native را در تنظیمات صدا فعال کنید."
                    }
                    val provider = secureSecrets.get("cloudAudioProvider")
                    check(provider == "android" || provider == "groq" || provider == "google") { "مقصد تشخیص گفتار تغییر کرده است." }
                    check(ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        "مجوز میکروفون لازم است."
                    }
                    val pcm = if (args.action == "audio") {
                        require(args.audio.length <= 2_700_000)
                        android.util.Base64.decode(args.audio, android.util.Base64.DEFAULT)
                    } else null
                    NativeSpeechPolicy.validateId(args.id)
                    check(pendingNativeSpeechId == null) { "Native microphone handoff already pending" }
                    pendingNativeSpeechId = args.id
                    WakeWordService.setCaptureActive(true) {
                        try {
                            check(pendingNativeSpeechId == args.id) { "Native microphone handoff cancelled" }
                            pendingNativeSpeechId = null
                            startNativeSpeechSession(args.id, args.language, pcm, args.followUp)
                            if (args.action == "start") WakeWordService.consumeHandoff()
                            invoke.resolve(nativeSpeech.state(args.id))
                        } catch (e: Exception) { invoke.reject(e.message ?: "Android STT unavailable") }
                    }
                    return@post
                } else when (args.action) {
                    "stop" -> nativeSpeech.stop(args.id)
                    "cancel" -> {
                        if (pendingNativeSpeechId == args.id) {
                            pendingNativeSpeechId = null
                            directWakeSpeechError = null
                            if (args.id.startsWith("wake-")) WakeWordService.nativeSpeechFinished()
                        }
                        nativeSpeech.cancel(args.id)
                    }
                    "poll" -> Unit
                    else -> error("Unknown native speech action")
                }
                invoke.resolve(nativeSpeech.state(args.id))
            } catch (e: Exception) { invoke.reject(e.message ?: "Android STT unavailable") }
        }
    }

    @Command
    fun getDeviceStats(invoke: Invoke) {
        val out = JSObject()
        val ctx = activity.applicationContext

        // ── Battery ──
        try {
            val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
            val level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
            if (level in 0..100) out.put("batteryPct", level)
            val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
            val status = ctx.registerReceiver(null, filter)
            // Some vendors do not implement CAPACITY; use only real sticky extras.
            if (level !in 0..100 && status != null) {
                val raw = status.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = status.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
                if (scale > 0 && raw in 0..scale) out.put("batteryPct", raw * 100L / scale)
            }
            val plugged = status?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
            val charging = plugged != null && plugged != 0
            if (plugged != null) out.put("charging", charging)
            if (status?.hasExtra(BatteryManager.EXTRA_TEMPERATURE) == true) {
                val tempTenth = status.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0)
                out.put("temp", tempTenth / 10.0)
            }
            // Time-to-full/empty isn't on all SDK levels — read sticky-broadcast extras when present.
            val remainSec = if (charging) {
                status?.getIntExtra("android.os.extra.CHARGING_TIME", -1) ?: -1
            } else {
                status?.getIntExtra("android.os.extra.DISCHARGING_TIME", -1) ?: -1
            }
            if (remainSec > 0) {
                val h = remainSec / 3600
                val m = (remainSec % 3600) / 60
                val t = if (h > 0) "${h}h ${m}m" else "${m}m"
                out.put("remaining", if (charging) "${t} to full" else "${t} left")
            }
        } catch (_: Exception) {
        }

        // ── RAM ──
        try {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val mem = ActivityManager.MemoryInfo()
            am.getMemoryInfo(mem)
            val ramTotal = mem.totalMem
            val ramAvail = mem.availMem
            if (ramTotal > 0) {
                out.put("ramTotalGb", ramTotal / (1024.0 * 1024.0 * 1024.0))
                out.put("ram", ((ramTotal - ramAvail) * 100.0 / ramTotal).toInt().coerceIn(0, 100))
            }
        } catch (_: Exception) {
        }

        // ── Internal storage ──
        try {
            val stat = StatFs(Environment.getDataDirectory().absolutePath)
            val total = stat.totalBytes
            val free = stat.availableBytes
            if (total > 0) {
                out.put("diskTotalGb", total / (1024.0 * 1024.0 * 1024.0))
                out.put("diskUsedGb", (total - free) / (1024.0 * 1024.0 * 1024.0))
                out.put("disk", ((total - free) * 100.0 / total).toInt().coerceIn(0, 100))
            }
        } catch (_: Exception) {
        }

        // ── CPU (delta from /proc/stat) ──
        try {
            out.put("cpu", sampleCpu())
        } catch (_: Exception) {
        }

        invoke.resolve(out)
    }

    private fun result(ok: Boolean, summary: String): JSObject =
        JSObject().apply {
            put("ok", ok)
            put("summary", summary)
        }

    private fun actionResult(receipt: JarvisAccessibilityService.ActionReceipt): JSObject =
        JSObject().apply {
            put("ok", receipt.ok)
            put("summary", receipt.summary)
            put("code", receipt.code)
            put("generation", receipt.generation)
        }

    private fun targetReceipt(args: TapArgs) = JarvisAccessibilityService.TargetReceipt(
        index = args.index,
        generation = args.observationGeneration,
        selector = args.selector,
        expectedApp = args.expectedApp,
        windowId = args.windowId,
    )

    private fun targetReceipt(args: SetTextArgs) = JarvisAccessibilityService.TargetReceipt(
        index = args.index,
        generation = args.observationGeneration,
        selector = args.selector,
        expectedApp = args.expectedApp,
        windowId = args.windowId,
    )

    private fun targetReceipt(args: TypeTextArgs) = JarvisAccessibilityService.TargetReceipt(
        index = args.index,
        generation = args.observationGeneration,
        selector = args.selector,
        expectedApp = args.expectedApp,
        windowId = args.windowId,
    )

    private fun serviceOff() = result(false, "The NEX accessibility service isn't enabled.")

    private fun sampleCpu(): Int {
        return try {
            BufferedReader(FileReader("/proc/stat")).use { br ->
                val line = br.readLine() ?: return lastCpuPct
                val parts = line.split("\\s+".toRegex()).drop(1).take(7)
                if (parts.size < 4) return lastCpuPct
                val nums = parts.map { it.toLongOrNull() ?: 0L }
                val idle = nums[3]
                val total = nums.sum()
                val diffIdle = idle - lastCpuIdle
                val diffTotal = total - lastCpuTotal
                lastCpuIdle = idle
                lastCpuTotal = total
                if (diffTotal > 0) {
                    lastCpuPct = ((100.0 * (diffTotal - diffIdle) / diffTotal).toInt()).coerceIn(0, 100)
                }
                lastCpuPct
            }
        } catch (_: Exception) {
            lastCpuPct
        }
    }

    private fun identityFailure(summary: String) = JSObject().apply {
        put("ok", false)
        put("summary", summary)
    }

    @Command
    fun configSecretSet(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigSecretSetArgs::class.java)
        if (args.name.trim() in setOf("cloudAudioProvider", "cloudAudioConsentAndroid"))
            activity.runOnUiThread { pendingNativeSpeechId = null; nativeSpeech.destroy() }
        val isEdgeConsent = args.name.trim() == EDGE_TTS_CONSENT_NAME
        if (isEdgeConsent) beginEdgeTtsConsentChange()
        autonomyScope.launch {
            try {
                secureSecrets.set(args.name, args.value)
                if (isEdgeConsent)
                    finishEdgeTtsConsentChange(args.value == EDGE_TTS_CONSENT_VERSION, saved = true)
                invoke.resolve(result(true, "Credential stored securely."))
            } catch (_: Exception) {
                if (isEdgeConsent) finishEdgeTtsConsentChange(granted = false, saved = false)
                invoke.resolve(result(false, "Credential could not be stored securely."))
            }
        }
    }

    @Command
    fun configSecretGet(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigSecretNameArgs::class.java)
        autonomyScope.launch {
            try {
                val value = secureSecrets.get(args.name)
                invoke.resolve(JSObject().apply {
                    put("ok", true)
                    put("present", value != null)
                    if (value != null) put("value", value)
                    put(
                        "summary",
                        if (value != null) "Credential loaded securely."
                        else "Credential is not configured.",
                    )
                })
            } catch (_: Exception) {
                invoke.resolve(JSObject().apply {
                    put("ok", false)
                    put("present", false)
                    put("summary", "Credential could not be loaded securely.")
                })
            }
        }
    }

    /** One shell command on the user's TV over network ADB (see TvAdb). `ok` means the
     *  command ran; whether it did what was meant is for the caller to read back. */
    @Command
    fun tvShell(invoke: Invoke) {
        val args = invoke.parseArgs(TvShellArgs::class.java)
        autonomyScope.launch {
            val r = tvAdb.shell(args.host, args.command)
            invoke.resolve(JSObject().apply {
                put("ok", r.ok)
                put("output", r.output)
                put("exitCode", r.exitCode)
                put("summary", r.summary)
            })
        }
    }

    /** Wake-on-LAN for the TV or the PC (WakeOnLan.kt). ok = the packet left the phone. */
    @Command
    fun wolSend(invoke: Invoke) {
        val args = invoke.parseArgs(WolSendArgs::class.java)
        autonomyScope.launch {
            val (ok, summary) = WakeOnLan.send(args.mac, args.near)
            invoke.resolve(result(ok, summary))
        }
    }

    /** A screenshot of the TV (TvAdb.capture), for tv_control look / task. */
    @Command
    fun tvCapture(invoke: Invoke) {
        val args = invoke.parseArgs(TvShellArgs::class.java)
        autonomyScope.launch {
            val c = tvAdb.capture(args.host)
            invoke.resolve(JSObject().apply {
                put("ok", c.ok)
                put("image", c.image)
                put("blocked", c.blocked)
                put("blank", c.blank)
                put("sig", c.sig)
                put("summary", c.summary)
            })
        }
    }

    @Command
    fun configSecretDelete(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigSecretNameArgs::class.java)
        if (args.name.trim() in setOf("cloudAudioProvider", "cloudAudioConsentAndroid"))
            activity.runOnUiThread { pendingNativeSpeechId = null; nativeSpeech.destroy() }
        val isEdgeConsent = args.name.trim() == EDGE_TTS_CONSENT_NAME
        if (isEdgeConsent) beginEdgeTtsConsentChange()
        autonomyScope.launch {
            try {
                secureSecrets.delete(args.name)
                if (isEdgeConsent) finishEdgeTtsConsentChange(granted = false, saved = true)
                invoke.resolve(result(true, "Credential removed."))
            } catch (_: Exception) {
                if (isEdgeConsent) finishEdgeTtsConsentChange(granted = false, saved = false)
                invoke.resolve(result(false, "Credential could not be removed."))
            }
        }
    }

    @Command
    fun identityInfo(invoke: Invoke) {
        try {
            val info = deviceIdentity.info()
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", info.deviceId)
                put("publicKey", info.publicKey)
                put("fingerprint", info.fingerprint)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Android Keystore identity is unavailable."))
        }
    }

    @Command
    fun identitySignAuth(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityAuthArgs::class.java)
        try {
            val signed = deviceIdentity.signAuth(args.hostId, args.nonce)
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", signed.deviceId)
                put("counter", signed.counter)
                put("signature", signed.signature)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Could not sign the PC authentication challenge."))
        }
    }

    @Command
    fun identitySignEnvelope(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityEnvelopeArgs::class.java)
        try {
            val signed = deviceIdentity.signEnvelope(
                args.connectionNonce,
                args.messageType,
                args.taskId,
                args.payloadDigest,
            )
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", signed.deviceId)
                put("counter", signed.counter)
                put("signature", signed.signature)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Could not sign the remote protocol envelope."))
        }
    }

    @Command
    fun identitySignPairing(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityPairingArgs::class.java)
        try {
            val signed = deviceIdentity.signPairing(
                args.hostId,
                args.challengeId,
                args.connectionNonce,
                args.deviceName,
            )
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put("deviceId", signed.deviceId)
                put("publicKey", signed.publicKey)
                put("fingerprint", signed.fingerprint)
                put("deviceName", signed.deviceName)
                put("signature", signed.signature)
            })
        } catch (_: Exception) {
            invoke.resolve(identityFailure("Could not prove the phone identity for pairing."))
        }
    }

    @Command
    fun identityVerifyHostChallenge(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityVerifyHostChallengeArgs::class.java)
        val verified = deviceIdentity.verifyHostChallenge(
            args.publicKey,
            args.expectedFingerprint,
            args.hostId,
            args.nonce,
            args.expiresAt,
            args.connectionId,
            args.signature,
        )
        invoke.resolve(JSObject().apply {
            put("ok", verified)
            put("verified", verified)
            put("summary", if (verified) "Host identity verified." else "Host identity verification failed.")
        })
    }

    @Command
    fun identityVerifyHostEnvelope(invoke: Invoke) {
        val args = invoke.parseArgs(IdentityVerifyHostEnvelopeArgs::class.java)
        val verified = deviceIdentity.verifyHostEnvelope(
            args.publicKey,
            args.expectedFingerprint,
            args.hostId,
            args.connectionNonce,
            args.counter,
            args.messageType,
            args.taskId,
            args.payloadDigest,
            args.signature,
        )
        invoke.resolve(JSObject().apply {
            put("ok", verified)
            put("verified", verified)
            put("summary", if (verified) "Host envelope verified." else "Host envelope verification failed.")
        })
    }

    @Command
    fun isEnabled(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("enabled", accessibilityEnabled()) })
    }

    @Command
    fun healthStatus(invoke: Invoke) {
        try {
            invoke.resolve(JSObject(EcosystemHealth.status(activity, accessibilityEnabled()).toString()))
        } catch (_: Exception) {
            invoke.reject("Health status is unavailable")
        }
    }

    @Command
    fun healthExport(invoke: Invoke) {
        try {
            EcosystemHealth.export(activity, invoke.parseArgs(HealthExportArgs::class.java).diagnosticsJson)
            invoke.resolve(result(true, "Choose where to save or share the diagnostics."))
        } catch (_: Exception) {
            invoke.resolve(result(false, "Diagnostics could not be exported."))
        }
    }

    /** A page NEX made runs in ArtifactViewer's sealed WebView; any artifact shares as a file;
     *  a document prints (Save as PDF). */
    @Command
    fun artifactAction(invoke: Invoke) {
        val args = invoke.parseArgs(ArtifactArgs::class.java)
        try {
            when (args.action) {
                "open" -> {
                    ArtifactViewer.open(activity, args.name, args.content)
                    invoke.resolve(result(true, "Opened ${args.name}."))
                }
                "share" -> {
                    ArtifactViewer.share(activity, args.name, args.content)
                    invoke.resolve(result(true, "Choose where to send ${args.name}."))
                }
                "print" -> {
                    ArtifactViewer.print(activity, args.name, args.content)
                    invoke.resolve(result(true, "Choose Save as PDF to keep ${args.name}."))
                }
                else -> invoke.resolve(result(false, "Unknown artifact action: ${args.action}."))
            }
        } catch (_: Exception) {
            val verb = when (args.action) { "share" -> "shared"; "print" -> "printed"; else -> "opened" }
            invoke.resolve(result(false, "It couldn't be $verb."))
        }
    }

    @Command
    fun taskBegin(invoke: Invoke) {
        val args = invoke.parseArgs(TaskBeginArgs::class.java)
        val taskId = TaskJournalPayloadPolicy.safeId(args.taskId)
        val idempotencyKey = TaskJournalPayloadPolicy.safeId(
            args.idempotencyKey.ifBlank { args.taskId },
        )
        val goal = TaskJournalPayloadPolicy.safeText(args.goal, 2_000, allowEmpty = false)
        // Blank risk = classify here, with the same classifier the operator enforces,
        // rather than keeping a second copy of it in the brain.
        val risk = if (args.risk.isBlank()) classifyGoalRisk(goal.orEmpty())
        else TaskJournalPayloadPolicy.safeRisk(args.risk)
        val capabilityProfile = TaskJournalPayloadPolicy.capabilityProfile(
            args.capabilityProfileJson,
        )
        val typedPlan = TaskJournalPayloadPolicy.typedPlan(args.typedPlanJson)
        if (taskId == null || idempotencyKey == null || goal == null || risk == null) {
            invoke.resolve(result(false, "A valid task id, goal, idempotency key, and R0-R3 risk are required."))
            return
        }
        if (capabilityProfile == null || typedPlan == null) {
            invoke.resolve(result(false, "Task metadata was invalid or contained sensitive material."))
            return
        }
        if (args.deadlineAtMs <= System.currentTimeMillis()) {
            invoke.resolve(result(false, "The task deadline has already expired."))
            return
        }
        launchCommand(invoke) {
            val nativeSourceDevice = deviceIdentity.info().deviceId
            if (
                args.sourceDeviceId.isNotBlank() &&
                args.sourceDeviceId.trim() != nativeSourceDevice
            ) {
                invoke.resolve(result(false, "The claimed task source did not match this device."))
                return@launchCommand
            }
            val now = System.currentTimeMillis()
            val outcome = autonomyDao.begin(
                AutonomyTaskEntity(
                    taskId = taskId,
                    idempotencyKey = idempotencyKey,
                    goal = goal,
                    state = "planning",
                    risk = risk,
                    deadlineAtMs = args.deadlineAtMs,
                    sourceDeviceId = nativeSourceDevice,
                    capabilityProfileJson = capabilityProfile,
                    retryBudget = args.retryBudget.coerceIn(0, 10),
                    typedPlanJson = typedPlan,
                    createdAtMs = now,
                    updatedAtMs = now,
                ),
            )
            val accepted = outcome.task
            if (accepted == null || outcome.conflict.isNotBlank()) {
                invoke.resolve(
                    result(
                        false,
                        if (outcome.conflict == "idempotency_conflict") {
                            "That idempotency key belongs to a different immutable task specification."
                        } else {
                            "That task id conflicts with an existing durable task."
                        },
                    ),
                )
                return@launchCommand
            }
            val terminal = accepted.state in setOf("succeeded", "failed", "cancelled") ||
                accepted.cancelRequested
            if (!terminal) {
                AutonomySupervisorService.start(activity, accepted.taskId)
            }
            invoke.resolve(JSObject().apply {
                put("ok", true)
                put(
                    "summary",
                    when {
                        outcome.created -> "Durable task accepted."
                        terminal -> "Existing terminal task returned idempotently."
                        else -> "Existing task resumed idempotently."
                    },
                )
                put("taskId", accepted.taskId)
                put("state", accepted.state)
                put("eventSeq", accepted.eventSeq)
                put("created", outcome.created)
                put("idempotent", !outcome.created)
                put("result", accepted.result)
                put("cancelRequested", accepted.cancelRequested)
                put(
                    "verified",
                    accepted.state == "succeeded" &&
                        accepted.verificationReceipt.isNotBlank() &&
                        accepted.verificationDigest.isNotBlank(),
                )
                put("verificationReceipt", accepted.verificationReceipt)
                put("verificationDigest", accepted.verificationDigest)
                put("verifiedAtMs", accepted.verifiedAtMs)
            })
        }
    }

    @Command
    fun taskCheckpoint(invoke: Invoke) {
        val args = invoke.parseArgs(TaskCheckpointArgs::class.java)
        val allowed = setOf("planning", "policy_check", "executing", "verifying", "suspended")
        if (args.taskId.isBlank() || args.state !in allowed) {
            invoke.resolve(result(false, "Invalid task checkpoint."))
            return
        }
        val receipt = TaskJournalPayloadPolicy.safeText(args.receipt, 800)
        val verifiedCheckpoint = TaskJournalPayloadPolicy.verifiedCheckpoint(
            args.verifiedCheckpoint,
        )
        if (receipt == null || verifiedCheckpoint == null) {
            invoke.resolve(result(false, "Checkpoint contained sensitive or malformed journal data."))
            return
        }
        launchCommand(invoke) {
            val changed = autonomyDao.checkpoint(
                args.taskId,
                args.state,
                args.step.coerceAtLeast(0),
                receipt,
                System.currentTimeMillis(),
                verifiedCheckpoint,
            )
            invoke.resolve(result(changed == 1, if (changed == 1) "Checkpoint persisted." else "Task is missing or cancelled."))
        }
    }

    @Command
    fun taskFinish(invoke: Invoke) {
        val args = invoke.parseArgs(TaskFinishArgs::class.java)
        val allowed = setOf("succeeded", "failed", "suspended", "cancelled")
        if (args.taskId.isBlank() || args.state !in allowed) {
            invoke.resolve(result(false, "Invalid terminal task state."))
            return
        }
        val verificationReceipt = args.verificationReceipt.trim()
        if (args.state == "succeeded" && !VERIFICATION_RECEIPT.matches(verificationReceipt)) {
            invoke.resolve(result(false, "Success rejected: a valid verification receipt is required."))
            return
        }
        launchCommand(invoke) {
            val accepted = finishJournalTask(
                activity,
                autonomyDao,
                args.taskId,
                args.state,
                args.result,
                verificationReceipt,
            )
            invoke.resolve(
                result(
                    accepted,
                    if (accepted) "Terminal result persisted."
                    else "Terminal transition rejected because the task is stale, cancelled, expired, or already terminal.",
                ),
            )
        }
    }

    @Command
    fun taskCancel(invoke: Invoke) {
        val args = invoke.parseArgs(TaskIdArgs::class.java)
        if (args.taskId.isBlank()) return invoke.resolve(result(false, "A task id is required."))
        service()?.cancelAllActions()
        launchCommand(invoke) {
            val changed = autonomyDao.cancel(args.taskId, System.currentTimeMillis())
            if (changed == 1) AutonomySupervisorService.cancel(activity, args.taskId)
            invoke.resolve(
                result(
                    changed == 1,
                    if (changed == 1) "Task cancelled and actuator lease invalidated."
                    else "Cancellation rejected because the task is missing or already terminal.",
                ),
            )
        }
    }

    // ── Native operator ──────────────────────────────────────────────────────────
    // The whole phone_task loop runs natively (NativeOperator / OperatorCore) because
    // a hidden WebView is paused ~60s after NEX leaves the foreground. JS starts a
    // task and polls its progress; it never has to be awake for the task to finish.

    @Command
    fun operatorStart(invoke: Invoke) {
        val args = invoke.parseArgs(OperatorStartArgs::class.java)
        val taskId = TaskJournalPayloadPolicy.safeId(args.taskId)
        val goal = args.goal.trim()
        if (taskId == null || goal.isEmpty()) {
            invoke.resolve(result(false, "A task id and goal are required."))
            return
        }
        if (service() == null) {
            invoke.resolve(result(false, "The NEX accessibility service isn't enabled.").apply {
                put("error", "accessibility_disabled")
            })
            return
        }
        // Consent for an external side effect (send, share, post, call) has to be taken
        // NOW, while NEX is on screen — mid-task, its UI is behind the driven app.
        val risk = classifyGoalRisk(goal)
        if (risk == "R2" && !args.consent) {
            invoke.resolve(result(false, "This task has an external side effect and needs approval first.").apply {
                put("error", "needs_consent")
                put("needsConsent", true)
                put("risk", risk)
            })
            return
        }
        val routes = NativeOperator.parseRoutes(args.routesJson)
        if (routes.isEmpty()) {
            invoke.resolve(result(false, "No usable model route was supplied.").apply { put("error", "no_routes") })
            return
        }
        launchCommand(invoke) {
            val row = autonomyDao.get(taskId)
            if (row == null || row.cancelRequested || row.state !in setOf("planning", "policy_check", "executing", "verifying")) {
                invoke.resolve(result(false, "The task journal has no active task $taskId.").apply { put("error", "task_journal_unavailable") })
                return@launchCommand
            }
            val error = NativeOperator.start(
                activity, autonomyDao, taskId, goal, args.consent && risk == "R2", routes, args.stayInApp,
            )
            invoke.resolve(
                if (error == null) result(true, "Phone task started.")
                else result(false, error).apply { put("error", "operator_busy") },
            )
        }
    }

    @Command
    fun operatorStatus(invoke: Invoke) {
        val args = invoke.parseArgs(OperatorStatusArgs::class.java)
        invoke.resolve(JSObject(NativeOperator.status(args.taskId, args.since).toString()))
    }

    @Command
    fun taskStatus(invoke: Invoke) {
        val args = invoke.parseArgs(TaskIdArgs::class.java)
        launchCommand(invoke) {
            val row = autonomyDao.get(args.taskId)
            if (row == null) {
                // JS forgets a remembered id on this code (a shell with nothing behind it).
                invoke.resolve(result(false, "Task not found.").apply { put("error", "not_found") })
            } else {
                invoke.resolve(JSObject().apply {
                    put("ok", true)
                    put("summary", row.state)
                    put("taskId", row.taskId)
                    put("goal", row.goal)
                    put("state", row.state)
                    put("step", row.step)
                    put("receipt", row.receipt)
                    put("result", row.result)
                    put("eventSeq", row.eventSeq)
                    put("idempotencyKey", row.idempotencyKey)
                    put("sourceDeviceId", row.sourceDeviceId)
                    put("capabilityProfileJson", row.capabilityProfileJson)
                    put("retryBudget", row.retryBudget)
                    put("retryCount", row.retryCount)
                    put("typedPlanJson", row.typedPlanJson)
                    put("lastVerifiedCheckpoint", row.lastVerifiedCheckpoint)
                    put("cancelRequested", row.cancelRequested)
                    put("verified", row.state == "succeeded" && row.verificationDigest.isNotBlank())
                    put("verificationReceipt", row.verificationReceipt)
                    put("verificationDigest", row.verificationDigest)
                    put("verifiedAtMs", row.verifiedAtMs)
                    put("updatedAtMs", row.updatedAtMs)
                    put("events", JSArray().apply {
                        autonomyDao.events(row.taskId, 0L, 200).forEach { event ->
                            put(JSObject().apply {
                                put("taskId", event.taskId)
                                put("seq", event.seq)
                                put("eventType", event.eventType)
                                put("state", event.state)
                                put("step", event.step)
                                put("checkpointJson", event.checkpointJson)
                                put("evidenceDigest", event.evidenceDigest)
                                put("createdAtMs", event.createdAtMs)
                            })
                        }
                    })
                })
            }
        }
    }

    /**
     * `service() != null` only reflects whether the OS has ALREADY bound our
     * accessibility service instance in this process — right after a cold app
     * launch (or if the system briefly rebinds it), that can lag a few hundred ms
     * behind the user's actual Settings toggle, which reported "please enable
     * accessibility" even when it was already granted. Fall back to reading the
     * system's own enabled-services list (the same source Settings ▸ Accessibility
     * itself reads from) so a merely-not-yet-bound service still counts as enabled.
     */
    private fun accessibilityEnabled(): Boolean {
        if (service() != null) return true
        val expected = "${activity.packageName}/${JarvisAccessibilityService::class.java.name}"
        val enabledList = Settings.Secure.getString(
            activity.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        ) ?: return false
        return enabledList.split(':').any { it.equals(expected, ignoreCase = true) }
    }

    @Command
    fun observe(invoke: Invoke) {
        val out = JSObject()
        val svc = service()
        if (svc == null) {
            out.put("app", "")
            out.put("nodes", JSArray())
            out.put("ready", false)
            invoke.resolve(out)
            return
        }
        val snapshot = svc.snapshot()
        val arr = JSArray()
        for (n in snapshot.nodes) {
            val jn = JSObject()
            jn.put("index", n.index)
            jn.put("text", n.text)
            jn.put("description", n.description)
            jn.put("id", n.id)
            jn.put("role", n.role)
            jn.put("enabled", n.enabled)
            jn.put("focused", n.focused)
            jn.put("clickable", n.clickable)
            jn.put("editable", n.editable)
            jn.put("scrollable", n.scrollable)
            jn.put("checked", n.checked)
            jn.put("selected", n.selected)
            jn.put("password", n.password)
            jn.put("actions", JSArray().apply { n.actions.forEach { put(it) } })
            jn.put("windowId", n.windowId)
            jn.put("path", n.path)
            jn.put("collectionIndex", n.collectionIndex)
            jn.put("selector", n.selector)
            jn.put(
                "bounds",
                JSObject().apply {
                    put("x", n.bounds.left)
                    put("y", n.bounds.top)
                    put("w", n.bounds.width())
                    put("h", n.bounds.height())
                },
            )
            arr.put(jn)
        }
        out.put("app", snapshot.app)
        out.put("nodes", arr)
        out.put("ready", true)
        out.put("generation", snapshot.generation)
        out.put("windowId", snapshot.windowId)
        out.put("observedAtMs", snapshot.observedAtMs)
        invoke.resolve(out)
    }

    @Command
    fun tap(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapArgs::class.java)
        svc.tapIndex(targetReceipt(args)) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun tapXy(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapXyArgs::class.java)
        svc.tapXY(args.x, args.y, args.observationGeneration, args.expectedApp) {
            invoke.resolve(actionResult(it))
        }
    }

    @Command
    fun longPress(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapArgs::class.java)
        svc.longPressIndex(targetReceipt(args)) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun doubleTap(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TapArgs::class.java)
        svc.doubleTapIndex(targetReceipt(args)) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun setText(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(SetTextArgs::class.java)
        svc.setTextIndex(targetReceipt(args), args.text) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun typeText(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(TypeTextArgs::class.java)
        svc.typeFocused(targetReceipt(args), args.text) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun scroll(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(ScrollArgs::class.java)
        svc.scrollDir(args.direction) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun back(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        svc.goBack { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun home(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        svc.goHome { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun swipe(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        val args = invoke.parseArgs(SwipeArgs::class.java)
        svc.dispatchSwipe(
            args.startX,
            args.startY,
            args.endX,
            args.endY,
            args.duration,
            args.observationGeneration,
            args.expectedApp,
        ) { invoke.resolve(actionResult(it)) }
    }

    @Command
    fun captureScreenshot(invoke: Invoke) {
        val svc = service() ?: return invoke.resolve(serviceOff())
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R) {
            invoke.resolve(result(false, "Screenshot requires Android 11+."))
            return
        }
        svc.captureScreenshotBase64 { base64 ->
            if (base64 == null) {
                invoke.resolve(result(false, "Failed to capture screenshot (null)."))
            } else {
                val out = JSObject()
                out.put("ok", true)
                out.put("base64", base64)
                invoke.resolve(out)
            }
        }
    }

    @Command
    fun openApp(invoke: Invoke) {
        val args = invoke.parseArgs(OpenAppArgs::class.java)
        if (service()?.isDeviceLocked() == true) {
            invoke.resolve(JSObject().apply {
                put("ok", false)
                put("summary", "The phone is locked; task suspended until unlock.")
                put("code", "device_locked")
            })
            return
        }
        val ok = launchApp(activity, args.name)
        invoke.resolve(result(ok, if (ok) "Opened ${args.name}." else "Couldn't find an app called ${args.name}."))
    }

    @Command
    fun openUrl(invoke: Invoke) {
        val args = invoke.parseArgs(OpenUrlArgs::class.java)
        var url = args.url.trim()
        if (url.isEmpty()) {
            invoke.resolve(result(false, "No URL given."))
            return
        }
        if (!url.contains("://")) url = "https://$url"
        // The URL is model-authored, and web pages the model read can steer it. Only
        // web links: a deep-link scheme (upi:, intent:, content:, an app's own) would
        // let injected text drive another app straight from open_website.
        val scheme = Uri.parse(url).scheme?.lowercase()
        if (scheme != "https" && scheme != "http") {
            invoke.resolve(result(false, "I only open web links (http/https), not $scheme: links."))
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
            invoke.resolve(result(true, "Opened $url."))
        } catch (_: Exception) {
            invoke.resolve(result(false, "Couldn't open that link."))
        }
    }

    @Command
    fun setVolume(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        val am = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        val level = args.level.coerceIn(0, 100)
        val vol = (level * max / 100.0).toInt().coerceIn(0, max)
        am.setStreamVolume(AudioManager.STREAM_MUSIC, vol, 0)
        val observed = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        val verified = observed == vol
        val actualPercent = if (max > 0) observed * 100 / max else 0
        invoke.resolve(result(verified, if (verified) "Media volume is $actualPercent%."
            else "The phone's volume did not reach the requested level.").apply {
            put("verification", JSONObject()
                .put("status", if (verified) "verified" else "unverified")
                .put("method", "android_audio_manager_readback")
                .put("expected", JSONObject().put("streamIndex", vol))
                .put("observed", JSONObject().put("streamIndex", observed)))
        })
    }

    @Command
    fun setWakeSensitivity(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        val level = WakeSensitivity.normalize(args.level)
        val saved = WakeWordManager.setSensitivity(activity.applicationContext, level)
        invoke.resolve(result(saved, if (saved) "Wake word sensitivity set to $level."
            else "Could not save wake word sensitivity. Please try again."))
    }

    @Command
    fun readClipboard(invoke: Invoke) {
        val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip
        if (clip == null || clip.itemCount == 0) {
            // Android 10+ hands an app that isn't in front no clip at all: that's not empty.
            val focused = activity.hasWindowFocus()
            invoke.resolve(
                result(
                    focused,
                    if (focused) "Your clipboard is empty."
                    else "Android only lets NEX read the clipboard while NEX is open on screen.",
                ),
            )
            return
        }
        val text = clip.getItemAt(0).coerceToText(activity)?.toString()?.trim().orEmpty()
        invoke.resolve(
            result(
                text.isNotEmpty(),
                if (text.isNotEmpty()) text else "Your clipboard is empty.",
            ),
        )
    }

    @Command
    fun openSystemSettings(invoke: Invoke) {
        val args = invoke.parseArgs(SystemSettingsArgs::class.java)
        val target = args.target.trim().lowercase()
        val action = when {
            target == "app_permissions" -> Settings.ACTION_APPLICATION_DETAILS_SETTINGS
            target == "background" -> Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS
            target == "notifications" -> Settings.ACTION_APP_NOTIFICATION_SETTINGS
            // Where "Digital assistant app" is chosen; Android has no direct role request for it.
            target == "assistant" -> Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS
            target.contains("wifi") -> Settings.ACTION_WIFI_SETTINGS
            target.contains("bluetooth") -> Settings.ACTION_BLUETOOTH_SETTINGS
            target.contains("battery") -> Settings.ACTION_BATTERY_SAVER_SETTINGS
            target.contains("location") -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
            target.contains("sound") || target.contains("volume") -> Settings.ACTION_SOUND_SETTINGS
            target.contains("accessibility") -> Settings.ACTION_ACCESSIBILITY_SETTINGS
            else -> Settings.ACTION_SETTINGS
        }
        try {
            val intent = Intent(action).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            if (target == "app_permissions") intent.data = Uri.parse("package:${activity.packageName}")
            if (target == "notifications") intent.putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
            activity.startActivity(intent)
            invoke.resolve(result(true, "Opened ${target.ifEmpty { "system" }} settings."))
        } catch (_: Exception) {
            invoke.resolve(result(false, "Couldn't open settings."))
        }
    }

    @Command
    fun closeApp(invoke: Invoke) {
        // Without kill permissions we send the user home — honest partial close.
        val args = invoke.parseArgs(CloseAppArgs::class.java)
        val name = args.name.trim()
        val intent = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        activity.startActivity(intent)
        invoke.resolve(
            result(
                true,
                if (name.isEmpty()) "Went to the home screen."
                else "Left $name — switched to the home screen.",
            ),
        )
    }

    @Command
    fun openAccessibilitySettings(invoke: Invoke) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(intent)
        invoke.resolve(result(true, "Opened Accessibility settings."))
    }

    // ── Read-only file access (Storage Access Framework) ────────────────────────
    // Scoped to ONE user-granted folder tree at a time — no broad filesystem access.
    // The JS side persists the returned tree `uri` and passes it back on every
    // read_file/list_directory call; nothing here is stored natively.

    @Command
    fun pickFolder(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(invoke, intent, "pickFolderResult")
    }

    @ActivityCallback
    private fun pickFolderResult(invoke: Invoke, activityResult: ActivityResult) {
        val uri = activityResult.data?.data
        if (activityResult.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(result(false, "No folder was chosen."))
            return
        }
        try {
            activity.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: Exception) {
        }
        val name = DocumentFile.fromTreeUri(activity, uri)?.name ?: uri.lastPathSegment ?: "folder"
        val out = result(true, "Granted read access to \"$name\".")
        out.put("uri", uri.toString())
        out.put("name", name)
        invoke.resolve(out)
    }

    /** Walk from the granted tree root through `/`-separated path segments. */
    private fun resolveDoc(treeUri: Uri, path: String): DocumentFile? {
        var doc: DocumentFile? = DocumentFile.fromTreeUri(activity, treeUri) ?: return null
        for (seg in path.split("/").filter { it.isNotBlank() }) {
            doc = doc?.listFiles()?.firstOrNull { it.name == seg }
            if (doc == null) return null
        }
        return doc
    }

    @Command
    fun listDirectory(invoke: Invoke) {
        val args = invoke.parseArgs(FileOpArgs::class.java)
        if (args.uri.isBlank()) {
            invoke.resolve(result(false, "No folder has been granted yet — choose one in Settings."))
            return
        }
        val treeUri = Uri.parse(args.uri)
        val dir = resolveDoc(treeUri, args.path)
        if (dir == null || !dir.isDirectory) {
            invoke.resolve(result(false, "Couldn't find that folder."))
            return
        }
        val children = dir.listFiles()
        val entries = JSArray()
        for (c in children) {
            entries.put(
                JSObject().apply {
                    put("name", c.name ?: "")
                    put("isDir", c.isDirectory)
                },
            )
        }
        val out = result(true, if (children.isEmpty()) "This folder is empty." else "Found ${children.size} item(s).")
        out.put("entries", entries)
        invoke.resolve(out)
    }

    @Command
    fun readFile(invoke: Invoke) {
        val args = invoke.parseArgs(FileOpArgs::class.java)
        if (args.uri.isBlank()) {
            invoke.resolve(result(false, "No folder has been granted yet — choose one in Settings."))
            return
        }
        val treeUri = Uri.parse(args.uri)
        val file = resolveDoc(treeUri, args.path)
        if (file == null || file.isDirectory) {
            invoke.resolve(result(false, "Couldn't find that file."))
            return
        }
        val maxBytes = 200_000
        if (file.length() > maxBytes) {
            invoke.resolve(result(false, "That file is too large to read here (over ${maxBytes / 1000} KB)."))
            return
        }
        try {
            val text = activity.contentResolver.openInputStream(file.uri)?.use {
                it.readBytes().toString(Charsets.UTF_8)
            }
            if (text == null) {
                invoke.resolve(result(false, "Couldn't open that file."))
                return
            }
            val out = result(true, "Read ${file.name}.")
            out.put("content", text)
            invoke.resolve(out)
        } catch (_: Exception) {
            invoke.resolve(result(false, "Couldn't read that file as text — it may be binary."))
        }
    }

    // ── Clock: alarms and timers in the user's REAL Clock app ───────────────────
    // Everything time-based goes through android.provider.AlarmClock, which hands
    // the request to whichever Clock app the user actually uses. Deliberately NOT
    // an in-app AlarmManager alarm: those live and die with this process, don't
    // appear anywhere the user can see or edit them, and are silently lost on
    // reboot. And deliberately NOT the accessibility operator either — these are
    // documented public intents, so there's no screen-driving to go wrong.
    //
    // EXTRA_SKIP_UI asks the Clock to set it without coming to the foreground. Most
    // Clock apps honour it; the ones that don't will show their own UI, which is
    // the correct fallback rather than a failure.

    private fun calendarDays(spec: String): ArrayList<Int> {
        val days = ArrayList<Int>()
        val s = spec.trim().lowercase()
        if (s.isEmpty()) return days
        val byName = mapOf(
            "mon" to Calendar.MONDAY, "tue" to Calendar.TUESDAY, "wed" to Calendar.WEDNESDAY,
            "thu" to Calendar.THURSDAY, "fri" to Calendar.FRIDAY, "sat" to Calendar.SATURDAY,
            "sun" to Calendar.SUNDAY,
        )
        when (s) {
            "daily", "everyday", "every day" -> days.addAll(byName.values)
            "weekdays" -> days.addAll(listOf(Calendar.MONDAY, Calendar.TUESDAY, Calendar.WEDNESDAY, Calendar.THURSDAY, Calendar.FRIDAY))
            "weekends" -> days.addAll(listOf(Calendar.SATURDAY, Calendar.SUNDAY))
            else -> for (part in s.split(",")) {
                val key = part.trim().take(3)
                byName[key]?.let { if (!days.contains(it)) days.add(it) }
            }
        }
        return days
    }

    /** Fire a Clock intent, or report honestly that no Clock app accepted it.
     *
     * ponytail: Android 10+ blocks background activity starts silently (no throw),
     * so a wake-word request made while NEX is backgrounded could no-op. In
     * practice the SYSTEM_ALERT_WINDOW grant this app already asks for exempts it.
     * If that turns out not to hold on some OEM, the upgrade path is a foreground
     * service or a notification the user taps — not a retry loop here. */
    private fun startClockIntent(intent: Intent, okMessage: String): JSObject {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(activity.packageManager) == null) {
            return result(false, "I couldn't find a clock app on this phone that handles that.")
        }
        return try {
            activity.startActivity(intent)
            result(true, okMessage)
        } catch (exc: Exception) {
            result(false, "The clock app wouldn't accept that: ${exc.message}")
        }
    }

    // ── Calendar: agenda items in the user's REAL calendar ──────────────────────
    // Same reasoning as the Clock above: an entry the user can only see inside
    // NEX isn't on their calendar in any sense that matters. Writes go through
    // CalendarContract so they land silently in whatever calendar they actually
    // use, and sync to every other device that calendar is signed into.
    //
    // Permission is asked for, never assumed: with WRITE_CALENDAR we insert
    // directly; without it we fall back to ACTION_INSERT, which needs no
    // permission and opens the calendar's own prefilled new-event screen. That
    // fallback is a real answer, not a failure — the user still gets the event.

    private fun hasCalendarWrite(): Boolean =
        ContextCompat.checkSelfPermission(activity, android.Manifest.permission.WRITE_CALENDAR) ==
            PackageManager.PERMISSION_GRANTED &&
        ContextCompat.checkSelfPermission(activity, android.Manifest.permission.READ_CALENDAR) ==
            PackageManager.PERMISSION_GRANTED

    /** The calendar to write into: the account's primary one, else the first the
     *  user can actually contribute to. Null when none is usable. */
    private fun primaryCalendarId(): Long? {
        val projection = arrayOf(
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.IS_PRIMARY,
            CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
        )
        return try {
            activity.contentResolver.query(
                CalendarContract.Calendars.CONTENT_URI, projection,
                "${CalendarContract.Calendars.VISIBLE} = 1", null, null,
            )?.use { c ->
                var fallback: Long? = null
                while (c.moveToNext()) {
                    val id = c.getLong(0)
                    val access = c.getInt(2)
                    if (access < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) continue
                    if (c.getInt(1) == 1) return@use id
                    if (fallback == null) fallback = id
                }
                fallback
            }
        } catch (_: SecurityException) {
            null
        }
    }

    @Command
    fun calendarAction(invoke: Invoke) {
        val args = invoke.parseArgs(CalendarArgs::class.java)
        val title = args.title.trim().ifEmpty { "NEX" }
        // A zero-length event renders as a point in time in most calendar UIs and is
        // easy to miss, so give a bare agenda item a sensible half-hour block.
        val start = args.startMillis
        val end = if (args.endMillis > start) args.endMillis else start + 30 * 60 * 1000

        val response = when (args.action.trim().lowercase()) {
            "add" -> {
                if (start <= 0) {
                    result(false, "I need a time before I can put that in your calendar.")
                } else if (!hasCalendarWrite()) {
                    // No permission: hand the event to the calendar's own new-event
                    // screen, which needs none. Deliberately NOT also firing a
                    // permission request here — that dialog and this activity would
                    // race, and the dialog loses. Permission is asked for from the
                    // Settings toggle ("request_permission"), where nothing competes.
                    val intent = Intent(Intent.ACTION_INSERT)
                        .setData(CalendarContract.Events.CONTENT_URI)
                        .putExtra(CalendarContract.Events.TITLE, title)
                        .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start)
                        .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end)
                    if (args.notes.isNotBlank()) {
                        intent.putExtra(CalendarContract.Events.DESCRIPTION, args.notes)
                    }
                    startClockIntent(intent, "Opened your calendar to add it — tap save.")
                } else {
                    val calId = primaryCalendarId()
                    if (calId == null) {
                        result(false, "I couldn't find a calendar on this phone I'm allowed to write to.")
                    } else {
                        try {
                            val values = ContentValues().apply {
                                put(CalendarContract.Events.CALENDAR_ID, calId)
                                put(CalendarContract.Events.TITLE, title)
                                put(CalendarContract.Events.DTSTART, start)
                                put(CalendarContract.Events.DTEND, end)
                                put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
                                if (args.notes.isNotBlank()) {
                                    put(CalendarContract.Events.DESCRIPTION, args.notes)
                                }
                            }
                            val uri = activity.contentResolver
                                .insert(CalendarContract.Events.CONTENT_URI, values)
                            val id = uri?.lastPathSegment?.toLongOrNull()
                            if (id == null) {
                                result(false, "Your calendar refused that event.")
                            } else {
                                result(true, "Added to your calendar.").apply { put("eventId", id) }
                            }
                        } catch (exc: Exception) {
                            result(false, "Couldn't write to your calendar: ${exc.message}")
                        }
                    }
                }
            }

            "remove" -> {
                if (args.eventId <= 0) {
                    result(false, "I don't have a calendar event id for that.")
                } else if (!hasCalendarWrite()) {
                    result(false, "I don't have permission to change your calendar.")
                } else {
                    try {
                        val uri = ContentUris.withAppendedId(
                            CalendarContract.Events.CONTENT_URI, args.eventId,
                        )
                        val n = activity.contentResolver.delete(uri, null, null)
                        if (n > 0) result(true, "Removed from your calendar.")
                        else result(false, "That event was already gone from your calendar.")
                    } catch (exc: Exception) {
                        result(false, "Couldn't remove that event: ${exc.message}")
                    }
                }
            }

            "show" -> {
                val at = if (start > 0) start else System.currentTimeMillis()
                val uri = CalendarContract.CONTENT_URI.buildUpon()
                    .appendPath("time").appendPath(at.toString()).build()
                startClockIntent(Intent(Intent.ACTION_VIEW).setData(uri), "Opened your calendar.")
            }

            // Called when the user switches calendar sync on, so the dialog appears
            // with NEX in front and nothing else competing for the foreground.
            "request_permission" -> {
                if (hasCalendarWrite()) {
                    result(true, "Calendar access already granted.")
                } else {
                    ActivityCompat.requestPermissions(
                        activity,
                        arrayOf(
                            android.Manifest.permission.READ_CALENDAR,
                            android.Manifest.permission.WRITE_CALENDAR,
                        ),
                        104,
                    )
                    result(true, "Asked for calendar access.")
                }
            }

            else -> result(false, "I don't know the calendar action '${args.action}'.")
        }
        invoke.resolve(response)
    }

    // ── One-step Android actions (DirectActions.kt) ─────────────────────────────
    // Off the main thread: several wait for Android to report the new state back.

    @Command
    fun deviceAction(invoke: Invoke) {
        val args = invoke.parseArgs(DeviceActionArgs::class.java)
        if (args.action in listOf("flashlight_on", "flashlight_off") &&
            ContextCompat.checkSelfPermission(activity, android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
        ) {
            activity.runOnUiThread {
                try {
                    ActivityCompat.requestPermissions(activity, arrayOf(android.Manifest.permission.CAMERA), 105)
                    invoke.resolve(JSObject().apply {
                        put("ok", false)
                        put("code", "needs_access")
                        put("summary", "Allow camera access for the flashlight, then ask again.")
                    })
                } catch (error: Exception) {
                    invoke.resolve(JSObject().apply {
                        put("ok", false)
                        put("code", "permission_denied")
                        put("summary", "Android could not request camera access: ${error.message}")
                    })
                }
            }
            return
        }
        autonomyScope.launch { invoke.resolve(DirectActions.device(activity, args)) }
    }

    /** "When I get home" routines ({name, lastRun} JSON) for ArrivalWatcher to watch for. */
    @Command
    fun arrivalSync(invoke: Invoke) {
        val args = invoke.parseArgs(ArrivalSyncArgs::class.java)
        autonomyScope.launch {
            ArrivalWatcher.sync(activity, args.namesJson)
            invoke.resolve(homeState(true, "ok"))
        }
    }

    /** Home Wi-Fi: "mark" the current one as home, "forget" them all, or "status". */
    @Command
    fun homeNetwork(invoke: Invoke) {
        val args = invoke.parseArgs(HomeNetworkArgs::class.java)
        autonomyScope.launch {
            when (args.action) {
                "mark" -> {
                    val (ok, summary, _) = ArrivalWatcher.markHome(activity)
                    invoke.resolve(homeState(ok, summary))
                }
                "forget" -> {
                    ArrivalWatcher.forgetHomes(activity)
                    invoke.resolve(homeState(true, "Forgot the home Wi-Fi."))
                }
                else -> invoke.resolve(homeState(true, "ok"))
            }
        }
    }

    private fun homeState(ok: Boolean, summary: String) = result(ok, summary).apply {
        put("homes", ArrivalWatcher.homeCount(activity))
        put("here", ArrivalWatcher.atHome(activity))
    }

    /** What's playing on the phone (DirectActions.mediaNow), for "send this to the TV". */
    @Command
    fun mediaNow(invoke: Invoke) {
        launchCommand(invoke) {
            val reply = DirectActions.mediaNow(activity)
            val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            reply.put("volumeReadback", JSONObject()
                .put("streamIndex", audio.getStreamVolume(AudioManager.STREAM_MUSIC))
                .put("maxStreamIndex", audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)))
            invoke.resolve(reply)
        }
    }

    /** WhatsApp on the phone (WhatsAppInbox): Settings ▸ PC & WhatsApp keeps it in step. */
    @Command
    fun whatsappConfig(invoke: Invoke) {
        val args = invoke.parseArgs(WhatsAppConfigArgs::class.java)
        WhatsAppInbox.configure(activity, args.enabled, args.allowed)
        invoke.resolve(result(true, if (args.enabled) "WhatsApp on." else "WhatsApp off.").apply {
            put("access", JarvisNotificationListener.enabled(activity))
        })
    }

    /** WhatsApp commands after `since` (WhatsAppInbox), and whether notification access
     *  is on (without it none arrive). */
    @Command
    fun pollWhatsapp(invoke: Invoke) {
        val args = invoke.parseArgs(WhatsAppPollArgs::class.java)
        invoke.resolve(JSObject().apply {
            put("boot", WhatsAppInbox.boot)
            put("seq", WhatsAppInbox.seq)
            put("access", JarvisNotificationListener.enabled(activity))
            put("commands", WhatsAppInbox.toJson(WhatsAppInbox.poll(args.since)))
        })
    }

    /** Answer one WhatsApp command in its chat, through WhatsApp's notification. */
    @Command
    fun whatsappReply(invoke: Invoke) {
        val args = invoke.parseArgs(WhatsAppReplyArgs::class.java)
        autonomyScope.launch {
            val (ok, summary) = WhatsAppInbox.reply(args.seq, args.text)
            invoke.resolve(result(ok, summary))
        }
    }

    /** The last text shared to NEX (ShareInbox); `seq` bumps once per share. */
    @Command
    fun pollShare(invoke: Invoke) {
        val s = ShareInbox.shared
        invoke.resolve(JSObject().apply {
            put("seq", s.seq)
            put("text", s.text)
            put("boot", ShareInbox.boot)
        })
    }

    /** Whether the assistant button was pressed since the last poll, and whether NEX
     *  is showing as a sheet over another app (AssistInbox). */
    @Command
    fun pollAssist(invoke: Invoke) {
        invoke.resolve(JSObject().apply {
            put("pressed", AssistInbox.consume())
            put("compact", AssistInbox.compact)
        })
    }

    /** Leave the sheet: `full` turns it into the whole app, otherwise NEX steps back
     *  to the app it was opened over (moveTaskToBack; onStop then makes it opaque). */
    @Command
    fun assistClose(invoke: Invoke) {
        val args = invoke.parseArgs(AssistCloseArgs::class.java)
        activity.runOnUiThread {
            if (args.full) AssistInbox.setCompact(activity, false) else activity.moveTaskToBack(true)
            invoke.resolve(JSObject().apply { put("compact", AssistInbox.compact) })
        }
    }

    @Command
    fun commAction(invoke: Invoke) {
        val args = invoke.parseArgs(CommActionArgs::class.java)
        autonomyScope.launch { invoke.resolve(DirectActions.comm(activity, args)) }
    }

    @Command
    fun notificationAction(invoke: Invoke) {
        val args = invoke.parseArgs(NotificationActionArgs::class.java)
        autonomyScope.launch { invoke.resolve(DirectActions.notifications(activity, args)) }
    }

    @Command
    fun clockAction(invoke: Invoke) {
        val args = invoke.parseArgs(ClockArgs::class.java)
        val label = args.label.trim()
        if (args.action.trim().lowercase() == "dismiss_timer") {
            autonomyScope.launch {
                val clock = Intent(AlarmClock.ACTION_SHOW_TIMERS).resolveActivity(activity.packageManager)?.packageName
                val stopped = clock != null && JarvisNotificationListener.instance?.stopSingleTimer(clock) == true
                invoke.resolve(if (stopped) result(true, "Timer stopped.") else {
                    // ACTION_DISMISS_TIMER without a timer URI only dismisses
                    // expired timers. It cannot prove a running timer stopped.
                    val opened = startClockIntent(Intent(AlarmClock.ACTION_SHOW_TIMERS),
                        "Opened your timers — choose the timer and tap Cancel. I couldn't confirm it stopped automatically.")
                    result(false, opened.optString("summary")).apply { put("error", "timer_not_stopped") }
                })
            }
            return
        }

        val response = when (args.action.trim().lowercase()) {
            "alarm" -> {
                if (args.hour !in 0..23 || args.minute !in 0..59) {
                    result(false, "I need a valid time of day to set that alarm.")
                } else {
                    val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                        putExtra(AlarmClock.EXTRA_HOUR, args.hour)
                        putExtra(AlarmClock.EXTRA_MINUTES, args.minute)
                        putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                        if (label.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, label)
                        // putIntegerArrayListExtra, not the generic putExtra: the
                        // Clock app reads this with getIntegerArrayListExtra, which
                        // only sees a value stored through the typed putter.
                        val days = calendarDays(args.days)
                        if (days.isNotEmpty()) putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, days)
                    }
                    val hhmm = String.format(Locale.US, "%02d:%02d", args.hour, args.minute)
                    val repeat = if (args.days.isNotBlank()) " (${args.days.trim()})" else ""
                    startClockIntent(intent, "Sent the $hhmm$repeat alarm request to your Clock app. Check there to confirm it was saved.").apply {
                        if (optBoolean("ok")) put("verification", JSONObject()
                            .put("status", "unverified").put("method", "android_clock_intent_accepted")
                            .put("expected", JSONObject().put("hour", args.hour).put("minute", args.minute)
                                .put("label", label).put("days", args.days)))
                    }
                }
            }

            "timer" -> {
                if (args.seconds <= 0) {
                    result(false, "I need a length for that timer.")
                } else {
                    val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
                        putExtra(AlarmClock.EXTRA_LENGTH, args.seconds)
                        putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                        if (label.isNotEmpty()) putExtra(AlarmClock.EXTRA_MESSAGE, label)
                    }
                    val mins = args.seconds / 60
                    val secs = args.seconds % 60
                    val spoken = when {
                        mins > 0 && secs > 0 -> "$mins min $secs sec"
                        mins > 0 -> "$mins minute" + if (mins == 1) "" else "s"
                        else -> "$secs second" + if (secs == 1) "" else "s"
                    }
                    startClockIntent(intent, "Sent the $spoken timer request to your Clock app. Check there to confirm it started.").apply {
                        if (optBoolean("ok")) put("verification", JSONObject()
                            .put("status", "unverified").put("method", "android_clock_intent_accepted")
                            .put("expected", JSONObject().put("seconds", args.seconds).put("label", label)))
                    }
                }
            }

            "show_alarms" ->
                startClockIntent(Intent(AlarmClock.ACTION_SHOW_ALARMS), "Opened your alarms.")

            "show_timers" ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startClockIntent(Intent(AlarmClock.ACTION_SHOW_TIMERS), "Opened your timers.")
                } else {
                    result(false, "This version of Android can't open the timer list directly.")
                }

            else -> result(false, "I don't know the clock action '${args.action}'.")
        }
        invoke.resolve(response)
    }
}
