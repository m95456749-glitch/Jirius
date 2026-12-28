package com.jarvis.phone

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import app.tauri.plugin.JSObject

/** All recognizer calls and state are main-thread confined. No retry loop or second
 * microphone for recorded-audio fallback. A service may still use its own network. */
internal class NativeSpeechSession(
    private val context: Context,
    private val partial: (JSObject) -> Unit,
    private val onRms: (Float) -> Unit = {},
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
            try { recognizer?.stopListening() } catch (_: Throwable) {}
            finish("")
        }
    }
    private var recognizer: SpeechRecognizer? = null
    private val audioManager by lazy { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }
    private var focusRequest: AudioFocusRequest? = null
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS) {
            handler.post { if (!done) finish("Audio focus was lost during speech recognition.") }
        }
    }
    private var legacyFocusHeld = false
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
    private var recognizerStartRetryUsed = false
    private var emptyTurnRetryCount = 0
    private var emptyTurnRetry: Runnable? = null
    private var followUpMode = false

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

    fun start(requestId: String, language: String, pcm: ByteArray?, followUp: Boolean = false) {
        // SpeechRecognizer.createSpeechRecognizer/startListening silently fail off the
        // main looper. Every caller already posts to main; hop there if one ever does not.
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post { start(requestId, language, pcm, followUp) }
            return
        }
        NativeSpeechPolicy.validateId(requestId)
        if (!done) throw IllegalStateException("تشخیص گفتار دیگری در حال اجراست.")
        dispose(retainConversationLease = true)
        id = requestId; clientId = requestId; text = ""; preview = ""; lastPartialText = ""; error = ""; done = false; heardSpeech = false; micReady = false
        this.language = language
        followUpMode = followUp
        languageUnavailableRetryUsed = false
        recognizerStartRetryUsed = false
        emptyTurnRetryCount = 0
        emptyTurnRetry?.let(handler::removeCallbacks); emptyTurnRetry = null
        try {
            if (MicrophoneOwnership.isNativeLease(ownership)) {
                check(MicrophoneOwnership.resumeNativeStt(ownership)) { "رزرو میکروفون مکالمه قابل بازیابی نیست." }
            } else {
                ownership = MicrophoneOwnership.acquireNative()
                    ?: throw IllegalStateException("میکروفون هنوز آزاد نشده است؛ دوباره تلاش کنید.")
            }
            if (!SpeechRecognizer.isRecognitionAvailable(context))
                throw IllegalStateException("موتور تشخیص گفتار Android نصب یا فعال نیست.")
            if (pcm != null) NativeSpeechPolicy.validatePcm(pcm, Build.VERSION.SDK_INT)
            // Standard Android recognition for fa-IR: leave offline mode unspecified so
            // devices without a downloaded Persian pack can use the online recognizer.
            beginRecognizer(requestId, pcm)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "STT_START_FAILED: ${e.message}")
            finish(e.message ?: "موتور Android در دسترس نیست.")
        }
    }

    /** Request transient focus for each recognizer instance; OEM speech services can
     * otherwise retain a stale focus grant across continuous listen/think/speak turns. */
    private fun requestRecognitionFocus(): Boolean {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build())
                .setAcceptsDelayedFocusGain(false)
                .setOnAudioFocusChangeListener(focusListener, handler)
                .build()
            focusRequest = request
            val granted = audioManager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            if (!granted) abandonRecognitionFocus()
            return granted
        }
        legacyFocusHeld = audioManager.requestAudioFocus(
            focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT,
        ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (!legacyFocusHeld) abandonRecognitionFocus()
        return legacyFocusHeld
    }

    private fun abandonRecognitionFocus() {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            focusRequest?.let { try { audioManager.abandonAudioFocusRequest(it) } catch (_: RuntimeException) { } }
        } else if (legacyFocusHeld) {
            try { audioManager.abandonAudioFocus(focusListener) } catch (_: RuntimeException) { }
        }
        focusRequest = null
        legacyFocusHeld = false
    }

    /** Build the intent, create the recognizer and start listening — main thread only. */
    private fun beginRecognizer(requestId: String, pcm: ByteArray?) {
        val mine = requestId
        check(requestRecognitionFocus()) { "Android audio focus was not granted for recognition." }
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
            private fun current() = id == mine && !done && recognizer === engine
            override fun onReadyForSpeech(params: Bundle?) {
                if (!current()) return
                micReady = true
                android.util.Log.i(TAG, "STT_MIC_OPEN seq=$mine")
                val readyState = state(if (clientId.isNotEmpty()) clientId else mine)
                onReady(readyState)
                partial(readyState)
            }
            override fun onBeginningOfSpeech() {
                if (!current()) return
                heardSpeech = true
                android.util.Log.i(TAG, "STT_BEGINNING_OF_SPEECH seq=$mine")
                silenceTimer?.let(handler::removeCallbacks)
                postSpeechWatchdog?.let(handler::removeCallbacks)
                renewPostSpeechWatchdog(mine)
                renewSessionTimeout(mine)
                scheduleSilenceTimer(mine)
            }
            override fun onRmsChanged(rmsdB: Float) {
                if (!current()) return
                onRms(rmsdB)
                // Keep the long-utterance guard alive while the recognizer is still
                // reporting audible speech; a single fixed timer must not truncate it.
                if (heardSpeech && rmsdB > -8f) {
                    renewPostSpeechWatchdog(mine)
                    renewSessionTimeout(mine)
                    scheduleSilenceTimer(mine)
                    handler.removeCallbacks(partialFinalizeRunnable)
                }
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {
                silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
                android.util.Log.i(TAG, "NEX: END_SPEECH")
                // Keep a short tail window for server-side recognition results that are
                // still in flight when the endpoint callback arrives. Any newer partial
                // updates lastPartialText; onResults wins immediately if it arrives first.
                handler.removeCallbacks(partialFinalizeRunnable)
                speechEndGraceRunnable?.let(handler::removeCallbacks)
                speechEndGraceRunnable = Runnable {
                    if (current() && lastPartialText.isNotBlank()) {
                        text = lastPartialText
                        finish("")
                    }
                }
                // The vendor may report endpointing before its final result arrives.
                // Keep this grace period aligned with the endpoint debounce.
                handler.postDelayed(speechEndGraceRunnable!!, NativeSpeechPolicy.COMPLETE_SILENCE_MS)
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onError(code: Int) {
                if (!current()) return
                if (NativeSpeechPolicy.shouldRetryRecognizerStart(code, recognizerStartRetryUsed)) {
                    retryRecognizerStart(mine, pcm, code)
                    return
                }
                handler.removeCallbacks(partialFinalizeRunnable)
                speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
                postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
                val errorName = when (code) {
                    SpeechRecognizer.ERROR_NO_MATCH -> "NO_MATCH"
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "SPEECH_TIMEOUT"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "NETWORK"
                    SpeechRecognizer.ERROR_AUDIO -> "AUDIO"
                    NativeSpeechPolicy.ERROR_RECOGNIZER_BUSY -> "RECOGNIZER_BUSY"
                    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "LANG_UNAVAILABLE"
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "PERMISSION"
                    else -> "STT_ERROR"
                }
                android.util.Log.w(TAG, "STT_ERROR: $code ($errorName) languageRetry=$languageUnavailableRetryUsed heard=$heardSpeech emptyRetry=$emptyTurnRetryCount")
                if ((code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) &&
                    lastPartialText.isBlank() && followUpMode && emptyTurnRetryCount < 3) {
                    retryEmptyTurn(mine)
                    return
                }
                if (lastPartialText.isNotBlank()) {
                    text = lastPartialText
                    finish("")
                    return
                }
                if (code == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE && !languageUnavailableRetryUsed) {
                    languageUnavailableRetryUsed = true
                    android.util.Log.w(TAG, "STT_LANGUAGE_UNAVAILABLE: 12; restarting cleanly without offline restriction")
                    retryWithoutOfflinePreference(mine, pcm)
                    return
                }
                finish(errorName)
            }
            override fun onResults(results: Bundle?) {
                if (!current()) return
                handler.removeCallbacks(partialFinalizeRunnable)
                speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
                postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
                text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    .ifBlank { lastPartialText }
                finish("")
            }
            override fun onPartialResults(results: Bundle?) {
                if (!current()) return
                val partialText = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()?.trim().orEmpty()
                preview = partialText
                if (partialText.isNotEmpty()) {
                    emptyTurnRetryCount = 0
                    lastPartialText = partialText
                    heardSpeech = true
                    scheduleSilenceTimer(mine)
                    renewPostSpeechWatchdog(mine)
                    renewSessionTimeout(mine)
                    handler.removeCallbacks(partialFinalizeRunnable)
                    val finalizeDelay = if (followUpMode) NativeSpeechPolicy.FOLLOW_UP_SILENCE_MS else NativeSpeechPolicy.COMPLETE_SILENCE_MS
                    handler.postDelayed(partialFinalizeRunnable, finalizeDelay)
                }
                partial(state(if (clientId.isNotEmpty()) clientId else mine))
            }
        })
        renewSessionTimeout(mine)
        if (pcm == null) scheduleSilenceTimer(mine)
        android.util.Log.i(TAG, "STT_LISTENING language=${NativeSpeechPolicy.locale(language)} mode=standard")
        try {
            engine.startListening(intent)
        } catch (error: RuntimeException) {
            if (retryRecognizerStart(requestId, pcm, NativeSpeechPolicy.ERROR_AUDIO)) return
            finish(error.message ?: "Android speech recognizer could not start.")
            return
        }
        if (pcm != null) {
            val output = pipe!![1]
            Thread({
                try { ParcelFileDescriptor.AutoCloseOutputStream(output).use { it.write(pcm) } }
                catch (_: Exception) { /* cancellation closes the pipe */ }
            }, "nex-stt-pcm").start()
        }
    }

    /** Retry the OEM audio-busy race once without ending the conversation lease. */
    private fun retryRecognizerStart(mine: String, pcm: ByteArray?, errorCode: Int): Boolean {
        if (!NativeSpeechPolicy.shouldRetryRecognizerStart(errorCode, recognizerStartRetryUsed)) return false
        recognizerStartRetryUsed = true
        micReady = false
        handler.removeCallbacks(partialFinalizeRunnable)
        speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
        postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
        timeout?.let(handler::removeCallbacks); timeout = null
        silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
        val old = recognizer
        recognizer = null
        abandonRecognitionFocus()
        try { old?.stopListening() } catch (_: Throwable) {}
        try { old?.cancel() } catch (_: Throwable) {}
        try { old?.destroy() } catch (_: Throwable) {}
        pipe?.forEach { try { it.close() } catch (_: Exception) {} }; pipe = null
        android.util.Log.w(TAG, "STT_AUDIO_HANDOFF_RETRY code=$errorCode delay=${NativeSpeechPolicy.RECOGNIZER_BUSY_RETRY_DELAY_MS}ms")
        handler.postDelayed({
            if (id != mine || done) return@postDelayed
            try {
                beginRecognizer(mine, pcm)
            } catch (error: Throwable) {
                finish(error.message ?: "Android speech recognizer could not restart.")
            }
        }, NativeSpeechPolicy.RECOGNIZER_BUSY_RETRY_DELAY_MS)
        return true
    }

    private fun renewSessionTimeout(mine: String) {
        timeout?.let(handler::removeCallbacks)
        timeout = Runnable {
            if (id == mine && !done) {
                if (lastPartialText.isNotBlank()) {
                    text = lastPartialText
                    finish("")
                } else {
                    finish("مهلت تشخیص گفتار Android تمام شد؛ دوباره صحبت کنید.")
                }
            }
        }
        handler.postDelayed(timeout!!, 35_000L)
    }

    private fun renewPostSpeechWatchdog(mine: String) {
        postSpeechWatchdog?.let(handler::removeCallbacks)
        postSpeechWatchdog = Runnable {
            if (id == mine && !done) {
                android.util.Log.w(TAG, "STT_POST_SPEECH_WATCHDOG: requesting final results seq=$mine")
                try { recognizer?.stopListening() }
                catch (e: RuntimeException) { android.util.Log.w(TAG, "STT watchdog stopListening failed: ${e.message}") }
            }
        }
        val delay = if (followUpMode) NativeSpeechPolicy.FOLLOW_UP_WATCHDOG_MS else NativeSpeechPolicy.POST_SPEECH_WATCHDOG_MS
        handler.postDelayed(postSpeechWatchdog!!, delay)
    }

    private fun scheduleSilenceTimer(mine: String) {
        silenceTimer?.let(handler::removeCallbacks)
        silenceTimer = Runnable {
            if (id == mine && !done) {
                if (lastPartialText.isNotBlank()) text = lastPartialText
                finish("")
            }
        }
        val delayMs = if (followUpMode) NativeSpeechPolicy.FOLLOW_UP_SILENCE_MS else NativeSpeechPolicy.COMPLETE_SILENCE_MS
        handler.postDelayed(silenceTimer!!, delayMs)
    }

    /** Bounded recovery for blank continuous turns; the existing conversation lease stays held. */
    private fun retryEmptyTurn(mine: String) {
        if (done || id != mine || !followUpMode || emptyTurnRetryCount >= 3) return
        emptyTurnRetryCount++
        handler.removeCallbacks(partialFinalizeRunnable)
        timeout?.let(handler::removeCallbacks); timeout = null
        silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
        postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
        val old = recognizer; recognizer = null
        abandonRecognitionFocus()
        try { old?.stopListening() } catch (_: Throwable) {}
        try { old?.cancel() } catch (_: Throwable) {}
        try { old?.destroy() } catch (_: Throwable) {}
        pipe?.forEach { try { it.close() } catch (_: Exception) {} }; pipe = null
        text = ""; preview = ""; lastPartialText = ""; error = ""; heardSpeech = false; micReady = false
        val delayMs = 250L * emptyTurnRetryCount
        emptyTurnRetry = Runnable {
            emptyTurnRetry = null
            if (!done && id == mine && followUpMode) {
                try { beginRecognizer(mine, null) }
                catch (e: Exception) { finish(e.message ?: "Android speech recognizer could not restart.") }
            }
        }
        handler.postDelayed(emptyTurnRetry!!, delayMs)
    }

    /** Recreate the recognizer once after Error 12 using the standard online-capable intent. */
    private fun retryWithoutOfflinePreference(mine: String, pcm: ByteArray?) {
        handler.removeCallbacks(partialFinalizeRunnable)
        timeout?.let(handler::removeCallbacks); timeout = null
        silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
        postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
        val old = recognizer; recognizer = null
        abandonRecognitionFocus()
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
            finish(e.message ?: "موتور Android در دسترس نیست.")
        }
    }

    fun stop(requestId: String) { if (owner(requestId) && !done) recognizer?.stopListening() }
    fun cancel(requestId: String) { if (owner(requestId)) { finish(""); text = ""; preview = "" } }
    fun releaseConversationLease() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post { releaseConversationLease() }
            return
        }
        done = true
        dispose(retainConversationLease = false)
        id = ""; clientId = ""; text = ""; preview = ""
    }
    fun destroy() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post { destroy() }
            return
        }
        done = true
        dispose(retainConversationLease = false)
        id = ""; text = ""; preview = ""
    }
    private fun finish(message: String) {
        val wasDone = done
        done = true; error = message
        dispose(retainConversationLease = true)
        if (!wasDone) {
            try { onFinish(state(id)) } catch (_: Exception) {}
        }
    }
    private fun dispose(retainConversationLease: Boolean = false) {
        check(Looper.myLooper() == Looper.getMainLooper()) {
            "SpeechRecognizer teardown must run on the main looper"
        }
        handler.removeCallbacks(partialFinalizeRunnable)
        emptyTurnRetry?.let(handler::removeCallbacks); emptyTurnRetry = null
        speechEndGraceRunnable?.let(handler::removeCallbacks); speechEndGraceRunnable = null
        timeout?.let(handler::removeCallbacks); timeout = null
        silenceTimer?.let(handler::removeCallbacks); silenceTimer = null
        postSpeechWatchdog?.let(handler::removeCallbacks); postSpeechWatchdog = null
        val old = recognizer; recognizer = null
        abandonRecognitionFocus()
        // On HyperOS explicitly stop capture, then cancel/destroy the service object.
        // finish() marks the session done first, so callbacks caused by stop are ignored.
        try { old?.stopListening() } catch (_: Throwable) {}
        try { old?.cancel() } catch (_: Throwable) {}
        try { old?.destroy() } catch (_: Throwable) {}
        pipe?.forEach { try { it.close() } catch (_: Exception) {} }; pipe = null
        if (retainConversationLease && MicrophoneOwnership.retainNativeForConversation(ownership)) {
            // SpeechRecognizer is gone, but the conversation reservation blocks wake-word
            // AudioRecord until JS explicitly closes on 6s silence or a farewell.
        } else {
            MicrophoneOwnership.releaseConversationStt(ownership)
            MicrophoneOwnership.finishNativeStt(ownership)
            ownership = null
        }
    }
}
