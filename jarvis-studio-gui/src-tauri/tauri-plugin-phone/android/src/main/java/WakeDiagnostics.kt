package com.jarvis.phone

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast

/** Critical recovery notification only; ordinary diagnostics stay in logcat. */
internal object WakeDiagnostics {
    const val WATCHDOG_LABEL = "[NEX - ⚠️] نجات اضطراری: میکروفون به اجبار آزاد شد"
    private val main: Handler by lazy { Handler(Looper.getMainLooper()) }

    fun watchdog(context: Context) {
        val app = context.applicationContext ?: context
        val show = Runnable {
            try { Toast.makeText(app, WATCHDOG_LABEL, Toast.LENGTH_SHORT).show() }
            catch (_: Throwable) { /* Critical recovery UI must not interfere with microphone recovery. */ }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) show.run() else main.post(show)
    }
}
