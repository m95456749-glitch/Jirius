package com.jarvis.phone

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast

/** Minimal field markers for the wake → janam → STT → chat → re-arm chain. */
internal object WakeDiagnostics {
    const val WAKE_LABEL = "[NEX: WAKE]"
    const val JANAM_DONE_LABEL = "[NEX: JANAM_DONE]"
    const val MIC_OPEN_LABEL = "[NEX: MIC_OPEN]"
    fun errorLabel(code: Int): String = "[NEX: ERR_$code]"
    fun errorLabel(reason: String): String = "[NEX: ERR_$reason]"

    private val main: Handler by lazy { Handler(Looper.getMainLooper()) }

    private fun show(context: Context, text: String) {
        val app = context.applicationContext ?: context
        val showToast = Runnable {
            try { Toast.makeText(app, text, Toast.LENGTH_SHORT).show() }
            catch (_: Throwable) { /* Diagnostic UI must never affect microphone state. */ }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) showToast.run() else main.post(showToast)
    }

    fun wake(context: Context) { show(context, WAKE_LABEL) }
    fun janamDone(context: Context) { show(context, JANAM_DONE_LABEL) }
    fun micOpen(context: Context) { show(context, MIC_OPEN_LABEL) }
    fun error(context: Context, code: Int) { show(context, errorLabel(code)) }
    fun error(context: Context, reason: String) { show(context, errorLabel(reason)) }
}
