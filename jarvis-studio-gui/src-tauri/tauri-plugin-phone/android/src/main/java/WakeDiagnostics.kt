package com.jarvis.phone

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast

/**
 * Field diagnostics for the wake → janam → STT chain: one short toast per stage so the
 * live phone test can tell "heard", "recording", and the exact recognizer failure code
 * apart without logcat. Labels are pure strings and unit-tested on the JVM; the Android
 * pieces are lazy so loading this object in a local unit test never touches a stub.
 */
internal object WakeDiagnostics {
    // TEMPORARY FIELD DIAGNOSTICS — remove after Redmi 13X handoff verification.
    const val WAKE_LABEL = "[NEX: WAKE]"
    const val JANAM_DONE_LABEL = "[NEX: JANAM_DONE]"
    const val ACT_REQ_LABEL = "[NEX: ACT_REQ]"
    const val SVC_REQ_LABEL = "[NEX: SVC_REQ]"
    const val MIC_OPEN_LABEL = "[NEX: MIC_OPEN]"
    const val LISTENING_LABEL = "[NEX: LISTENING]"
    const val HEARD_LABEL = "[NEX: HEARD]"
    const val SPEECH_BEGINNING_LABEL = "[NEX: SPEECH_BEGINNING]"
    const val END_SPEECH_LABEL = "[NEX: END_SPEECH]"
    const val CANCEL_LABEL = "[NEX: CANCEL]"
    fun errorLabel(code: Int): String = "[NEX: ERR_$code]"
    fun errorLabel(reason: String): String = "[NEX: ERR_$reason]"
    private val main: Handler by lazy { Handler(Looper.getMainLooper()) }
    private fun show(context: Context, text: String) {
        val app = context.applicationContext ?: context
        val showToast = Runnable {
            try { Toast.makeText(app, text, Toast.LENGTH_SHORT).show() }
            catch (_: RuntimeException) { }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) showToast.run() else main.post(showToast)
    }
    fun wake(context: Context) { show(context, WAKE_LABEL) }
    fun janamDone(context: Context) { show(context, JANAM_DONE_LABEL) }
    fun activityRequest(context: Context) { show(context, ACT_REQ_LABEL) }
    fun serviceRequest(context: Context) { show(context, SVC_REQ_LABEL) }
    fun heard(context: Context) { show(context, HEARD_LABEL) }
    fun listening(context: Context) { show(context, LISTENING_LABEL) }
    fun micOpen(context: Context) { show(context, MIC_OPEN_LABEL) }
    fun speechBeginning(context: Context) { show(context, SPEECH_BEGINNING_LABEL) }
    fun endSpeech(context: Context) { show(context, END_SPEECH_LABEL) }
    fun cancel(context: Context) { show(context, CANCEL_LABEL) }
    fun error(context: Context, code: Int) { show(context, errorLabel(code)) }
    fun error(context: Context, reason: String) { show(context, errorLabel(reason)) }
}
