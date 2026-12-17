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
    const val WAKE_LABEL = "[NEX: WAKE]"
    const val LISTENING_LABEL = "[NEX: LISTENING]"
    const val MIC_OPEN_LABEL = "[NEX: MIC_OPEN]"
    const val SPEECH_BEGINNING_LABEL = "[NEX: SPEECH_BEGINNING]"
    fun errorLabel(code: Int): String = "[NEX: ERR_$code]"
    fun errorLabel(reason: String): String = "[NEX: ERR_$reason]"
    private val main: Handler by lazy { Handler(Looper.getMainLooper()) }
    private fun show(context: Context, text: String) {
        val app = context.applicationContext ?: context
        main.post {
            try { Toast.makeText(app, text, Toast.LENGTH_SHORT).show() }
            catch (_: RuntimeException) { }
        }
    }
    fun wake(context: Context) { show(context, WAKE_LABEL) }
    fun listening(context: Context) { show(context, LISTENING_LABEL) }
    fun micOpen(context: Context) { show(context, MIC_OPEN_LABEL) }
    fun speechBeginning(context: Context) { show(context, SPEECH_BEGINNING_LABEL) }
    fun error(context: Context, code: Int) { show(context, errorLabel(code)) }
    fun error(context: Context, reason: String) { show(context, errorLabel(reason)) }
}
