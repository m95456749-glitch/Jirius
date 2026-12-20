package com.jarvis.phone

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.widget.Toast
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import app.tauri.plugin.JSObject

/** All recognizer calls and state are main-thread confined. No retry loop or second
 * microphone for recorded-audio fallback. A service may still use its own network. */
internal class NativeSpeechSession(
    private val context: Context,
    private val partial: (JSObject) -> Unit,
    private val onReady: (JSObject) -> Unit = {},
    /** Called once when the session ends, on the main thread, with its final state. */
    private val onFinish: (JSObject) -> Unit = {},
) {
    private companion object {
        const val TAG = "JarvisWW"
    }

    private val handler = Handler(Looper.getMainLooper())
    private var ownership: MicrophoneOwnership.Lease? = null
    private var silenceTimer: Runnable? = null
    private var postSpeechWatchdog: Runnable? = null
    private var speechEndGraceRunnable: Runnable? = null
    private var lastPartialText = ""
    private val partialFinalizeRunnable = Runnable {
        if (lastPartialText.isNotBlank() && !done) {
            text = lastPartialText
            android.util.Log.i(TAG, "STT_PARTIAL_DEBOUNCE_AUTO_FINISH")
            safeToast("[NEX: HEARD] $lastPartialText")
            try { recognizer?.stopListening() } catch (_: Throwable) {}
            finish("")
        }
    }
    private var recognizer: SpeechRecognizer? = null
    private var pipe: Array<ParcelFileDescriptor>? = null
    private var id = ""
    /** The id JS polls by. The service starts a session under its own wake id, then
     *  rebinds it to the WebView's request id when JS attaches (see WakeWordService). */
    private var clientId = ""
    private var language = "fa"
    private var text = ""
    private var preview = ""
    private var error = ""
    private var heardSpeech = false
    private var micReady = false
    private var done = true
    private var timeout: Runnable? = null
    private var languageUnavailableRetryUsed = false

    /** Best-effort diagnostic toast: harmless with Android's throwing JVM stubs, but
     * always dispatched to the UI thread on-device. Toast APIs may fail at any stage. */
    private fun safeToast(message: String) {
        try {
            val appContext = try { context.applicationContext ?: context }
            catch (_: Throwable) { context }
            val showToast = Runnable {
                try {
                    try { Toast.makeText(appContext, message, Toast.LENGTH_SHORT).show() }
                    catch (_: Throwable) { /* Android widget stubs can throw or return null. */ }
                } catch (_: Throwable) { /* Diagnostics must never break recognition. */ }
            }
            try {
                if (Looper.myLooper() == Looper.getMainLooper()) showToast.run()
                else handler.post { try { showToast.run() } catch (_: Throwable) {} }
            } catch (_: Throwable) { /* Headless JVM may not provide a usable Looper. */ }
        } catch (_: Throwable) { /* Toasts are strictly non-critical. */ }
    }

    fun state(requestId: String): JSObject = JSObject().apply {
        val mine = owner(requestId)
        put("id", requestId)
        put("ok", mine)
        put("done", done)
        put("text", if (mine) text else "")
        put("partial", if (mine) preview else "")
        put("listening", mine && micReady && !done)
        put("error", if (mine) error else "نشست تشخیص گفتار پایان یافته است.")
    }

    private fun owner(requestId: String): Boolean =
        requestId.isNotEmpty() && (requestId == clientId || requestId == id)

    /** Rebind the session to JS's request id; callbacks keep the id it started with. */
    fun bind(requestId: String) {
        NativeSpeechPolicy.validateId(requestId)
        clientId = requestId
    }

    fun start(requestId: String, language: String, pcm: ByteArray?) {
        // SpeechRecognizer.createSpeechRecognizer/startListening silently fail off the
        // main looper. Every caller already posts to main; hop there if one ever does not.
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post { start(requestId, language, pcm) }
            return
        }
        NativeSpeechPolicy.validateId(requestId)
        if (!done) throw IllegalStateException("تشخیص گفتار دیگری در حال اجراست.")
        dispose()
        id = requestId; clientId = requestId; text = ""; preview = ""; lastPartialText = ""; error = ""; done = false; heardSpeech = false; micReady = false
        this.language = language
        languageUnavailableRetryUsed = false
        try {
            ownership = MicrophoneOwnership.acquireNative()
                ?: throw IllegalStateException("میکروفون هنوز آزاد نشده است؛ دوباره تلاش کنید.")
            if (!SpeechRecognizer.isRecognitionAvailable(context))
                throw IllegalStateException("موتور تشخیص گفتار Android نصب یا فعال نیست.")
            if (pcm != null) NativeSpeechPolicy.validatePcm(pcm, Build.VERSION.SDK_INT)
            // Standard Android recognition for fa-IR: leave offline mode unspecified so
            // devices without a downloaded Persian pack can use the online recognizer.
            beginRecognizer(requestId, pcm)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "STT_START_FAILED: ${e.message}")
            safeToast(WakeDiagnostics.errorLabel("START"))
            finish(e.message ?: "موتور Android در دسترس نیست.")
        }
    }

    /** Build the intent, create the recognizer and start listening — main thread only. */
    private fun beginRecognizer(requestId: String, pcm: ByteArray?) {
        val mine = requestId
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, NativeSpeechPolicy.locale(language))
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy.COMPLETE_SILENCE_MS)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy.POSSIBLY_COMPLETE_SILENCE_MS)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, NativeSpeechPolicy.MINIMUM_INPUT_MS)
        }
        if (pcm != null) {
            pipe = ParcelFileDescriptor.createPipe()
            intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe!![0])
            intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16_000)
        }
        val engine = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = engine
        engine.setRecognitionListener(object : RecognitionListener {
            private fun current() = id == mine && !done
            override fun onReadyForSpeech(params: Bundle?) {
                if (!current()) return
                micReady = true
                android.util.Log.i(TAG, "STT_MIC_OPEN seq=$mine")
                safeToast(WakeDiagnostics.MIC_OPEN_LABEL)
                val readyState = state(if (clientId.isNotEmpty()) clientId else mine)
                onReady(readyState)
                partial(readyState)
            }
            override fun onBeginningOfSpeech() {
                if (!current()) return
                heardSpeech = true
                android.util.Log.i(TAG, "STT_BEGINNING_OF_SPEECH seq=$mine")
                safeToast(WakeDiagnostics.SPEECH_BEGINNING_LABEL)
                silenceTimer?.let(handler::removeCallbacks)
                postSpeechWatchdog?.let(handler::removeCallbacks)
                postSpeechWatchdog = Runnable {
                    if (current()) {
                        android.util.Log.w(TAG, "STT_POST_SPEECH_WATCHDOG: requesting final results seq=$mine")
                        try { recognizer?.stopListening() }
                        catch (e: RuntimeException) { android.util.Log.w(TAG, "STT watchdog stopListening failed: ${e.message}") }
                    }
                }
                handler.postDelayed(postSpeechWatchdog!!, NativeSpeechPolicy.POST_SPEECH_WATCHDOG_MS)
            }
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {
                android.util.Log.i(TAG, "NEX: END_SPEECH")
                safeToast(WakeDiagnostics.END_SPEECH_LABEL)
                // Keep a short tail window for server-side recognition results that are
                // still in flight when the endpoint callback arrives. Any newer partial
                // updates lastPartialText; onResults wins immediately if it arrives first.
                handler.removeCallbacks(partialFinalizeRunnable)
                speechEndGraceRunnable?.let(handler::removeCallbacks)
                speechEndGraceRunnable = Runnable {
                    if (current() && lastPartialText.isNotBlank()) {
                        text = lastPartialText
                        safeToast("[NEX: HEARD] $text")
                        finish("")
                    }
                }
                handler.postDelayed(speechEndGraceRunnable!!, 500L)
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onError(code: Int) {
                if (!current()) return
                handler.removeCallbacks(partialFinalizeRunnable)
                speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
                postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
                val errorName = when (code) {
                    SpeechRecognizer.ERROR_NO_MATCH -> "NO_MATCH"
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "SPEECH_TIMEOUT"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "NETWORK"
                    SpeechRecognizer.ERROR_AUDIO -> "AUDIO"
                    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "LANG_UNAVAILABLE"
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "PERMISSION"
                    else -> "STT_ERROR"
                }
                android.util.Log.w(TAG, "STT_ERROR: $code ($errorName) languageRetry=$languageUnavailableRetryUsed heard=$heardSpeech")
                if (lastPartialText.isNotBlank()) {
                    text = lastPartialText
                    safeToast("[NEX: HEARD] $text")
                    finish("")
                    return
                }
                if (code == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE && !languageUnavailableRetryUsed) {
                    languageUnavailableRetryUsed = true
                    android.util.Log.w(TAG, "STT_LANGUAGE_UNAVAILABLE: 12; restarting cleanly without offline restriction")
                    retryWithoutOfflinePreference(mine, pcm)
                    return
                }
                safeToast("[NEX: ERR_$code ($errorName)]")
                finish(errorName)
            }
            override fun onResults(results: Bundle?) {
                if (!current()) return
                handler.removeCallbacks(partialFinalizeRunnable)
                speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
                postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
                text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    .ifBlank { lastPartialText }
                if (text.isNotBlank()) safeToast("[NEX: HEARD] $text")
                finish("")
            }
            override fun onPartialResults(results: Bundle?) {
                if (!current()) return
                val partialText = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()?.trim().orEmpty()
                preview = partialText
                if (partialText.isNotEmpty()) {
                    lastPartialText = partialText
                    heardSpeech = true
                    silenceTimer?.let(handler::removeCallbacks)
                    safeToast("[NEX: PARTIAL] $partialText")
                    handler.removeCallbacks(partialFinalizeRunnable)
                    handler.postDelayed(partialFinalizeRunnable, 1_200L)
                }
                partial(state(if (clientId.isNotEmpty()) clientId else mine))
            }
        })
        timeout = Runnable {
            if (id == mine && !done) {
                if (lastPartialText.isNotBlank()) {
                    text = lastPartialText
                    finish("")
                } else {
                    safeToast(WakeDiagnostics.errorLabel("TIMEOUT"))
                    finish("مهلت تشخیص گفتار Android تمام شد؛ دوباره صحبت کنید.")
                }
            }
        }
        handler.postDelayed(timeout!!, 35_000)
        if (pcm == null) {
            silenceTimer = Runnable {
                if (id == mine && !done) {
                    if (lastPartialText.isNotBlank()) text = lastPartialText
                    finish("")
                }
            }
            handler.postDelayed(silenceTimer!!, 5_000)
        }
        safeToast(WakeDiagnostics.LISTENING_LABEL)
        android.util.Log.i(TAG, "STT_LISTENING language=${NativeSpeechPolicy.locale(language)} mode=standard")
        engine.startListening(intent)
        if (pcm != null) {
            val output = pipe!![1]
            Thread({
                try { ParcelFileDescriptor.AutoCloseOutputStream(output).use { it.write(pcm) } }
                catch (_: Exception) { /* cancellation closes the pipe */ }
            }, "nex-stt-pcm").start()
        }
    }

    /** Recreate the recognizer once after Error 12 using the standard online-capable intent. */
    private fun retryWithoutOfflinePreference(mine: String, pcm: ByteArray?) {
        handler.removeCallbacks(partialFinalizeRunnable)
        timeout?.let(handler::removeCallbacks); timeout = null
        silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
        postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
        val old = recognizer; recognizer = null
        if (old != null) safeToast(WakeDiagnostics.CANCEL_LABEL)
        try { old?.stopListening() } catch (_: Throwable) {}
        try { old?.cancel() } catch (_: Throwable) {}
        try { old?.destroy() } catch (_: Throwable) {}
        pipe?.forEach { try { it.close() } catch (_: Exception) {} }; pipe = null
        text = ""; preview = ""; lastPartialText = ""; error = ""; heardSpeech = false; micReady = false
        try {
            if (ownership == null) {
                ownership = MicrophoneOwnership.acquireNative()
                    ?: throw IllegalStateException("میکروفون هنوز آزاد نشده است؛ دوباره تلاش کنید.")
            }
            beginRecognizer(mine, pcm)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "STT_LANGUAGE_RETRY_FAILED: ${e.message}")
            safeToast(WakeDiagnostics.errorLabel("LANGUAGE_RETRY"))
            finish(e.message ?: "موتور Android در دسترس نیست.")
        }
    }

    fun stop(requestId: String) { if (owner(requestId) && !done) recognizer?.stopListening() }
    fun cancel(requestId: String) { if (owner(requestId)) { if (recognizer == null) safeToast(WakeDiagnostics.CANCEL_LABEL); finish(""); text = ""; preview = "" } }
    fun destroy() { finish(""); id = ""; text = ""; preview = "" }
    private fun finish(message: String) {
        val wasDone = done
        done = true; error = message
        dispose()
        if (!wasDone) {
            try { onFinish(state(id)) } catch (_: Exception) {}
        }
    }
    private fun dispose() {
        check(Looper.myLooper() == Looper.getMainLooper()) {
            "SpeechRecognizer teardown must run on the main looper"
        }
        handler.removeCallbacks(partialFinalizeRunnable)
        speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
        timeout?.let(handler::removeCallbacks); timeout = null
        silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
        postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
        val old = recognizer; recognizer = null
        if (old != null) safeToast(WakeDiagnostics.CANCEL_LABEL)
        // On HyperOS explicitly stop capture, then cancel/destroy the service object.
        // finish() marks the session done first, so callbacks caused by stop are ignored.
        try { old?.stopListening() } catch (_: Throwable) {}
        try { old?.cancel() } catch (_: Throwable) {}
        try { old?.destroy() } catch (_: Throwable) {}
        pipe?.forEach { try { it.close() } catch (_: Exception) {} }; pipe = null
        MicrophoneOwnership.finishNativeStt(ownership); ownership = null
    }
}
