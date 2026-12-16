package com.arvo.app

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Build
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import com.jarvis.phone.AssistInbox
import com.jarvis.phone.RoutineAlarms
import com.jarvis.phone.ShareInbox

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The UI is always dark. The default (auto) style follows the SYSTEM theme, so a
    // phone in light mode drew dark status-bar icons on the dark HUD — unreadable.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    RoutineAlarms.takeTap(intent)
    ShareInbox.take(intent)
    AssistInbox.takeWakeLaunch(intent)
    val woke = takeWakeAndLightScreen()
    if (AssistInbox.take(this, intent) || woke) AssistInbox.setCompact(this, true)
  }

  // Called only for a fresh process-local wake marker. Do not dismiss the keyguard
  // or unlock secure keyguard. Android may still deny background starts.
  private fun takeWakeAndLightScreen(): Boolean {
    if (!AssistInbox.takeWake()) return false
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    // Bounded entry window: do not keep a phone bright indefinitely after a false wake.
    window.decorView.postDelayed({ window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }, 20_000L)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    }
    else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    }
    return true
  }

  // A routine notification's tap is taken here, not in PhonePlugin: Tauri registers its
  // plugins only after the WebView starts, and a tap that brings a killed NEX back
  // arrives as onNewIntent before that, so the plugin never saw it (2026-10-18, live).
  // A share from another app's Share sheet and an assistant press arrive the same way.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    RoutineAlarms.takeTap(intent)
    ShareInbox.take(intent)
    // The assistant gesture, or "Hey Jarvis" said over another app (WakeWordService).
    AssistInbox.takeWakeLaunch(intent)
    val woke = takeWakeAndLightScreen()
    if (AssistInbox.take(this, intent) || woke) AssistInbox.setCompact(this, true)
  }

  // wry paints its configured background on the WebView right after this hook: repaint
  // after it, or a gesture that cold-starts NEX covers the screen in the app's dark.
  override fun onWebViewCreate(webView: WebView) {
    webView.post { AssistInbox.paint(this) }
  }

  // Back with nothing left to close (no open panel listening, no web history) goes to the
  // background, as Android 12+ does for launcher apps. The default finished the activity,
  // and the Exit event that follows ends the whole process (lib.rs `_exit`): the wake word
  // and accessibility service restarted and the next open was a cold start (live
  // 2026-11-29). Tauri's AppPlugin and WryActivity call this as their fallback once they
  // have disabled their own callbacks, so it only runs when nobody else wants Back.
  @Suppress("OVERRIDE_DEPRECATION") // the callers above still use onBackPressed()
  override fun onBackPressed() {
    if (onBackPressedDispatcher.hasEnabledCallbacks()) super.onBackPressed() else moveTaskToBack(true)
  }

  // Left for another app, Home or the lock screen: come back as the full app. A return
  // from Recents carries no intent that could say otherwise.
  override fun onStart() {
    super.onStart()
    AssistInbox.shown = true
  }

  override fun onStop() {
    super.onStop()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setTurnScreenOn(false)
      setShowWhenLocked(false)
    }
    else {
      @Suppress("DEPRECATION")
      window.clearFlags(WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    }
    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    AssistInbox.shown = false
    AssistInbox.setCompact(this, false)
  }
}
