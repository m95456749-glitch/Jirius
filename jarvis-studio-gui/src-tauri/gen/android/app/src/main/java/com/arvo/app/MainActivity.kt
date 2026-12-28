package com.arvo.app

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import com.jarvis.phone.AssistInbox
import com.jarvis.phone.RoutineAlarms
import com.jarvis.phone.ShareInbox

class MainActivity : TauriActivity() {
  private val wakeCommandHandler = Handler(Looper.getMainLooper())
  @Volatile private var wakeCommandWebView: WebView? = null
  private var pendingWakeCommand: Pair<Int, String>? = null
  private var wakeCommandAttempts = 0
  private val retryWakeCommand = object : Runnable {
    override fun run() {
      val command = pendingWakeCommand ?: return
      val webView = wakeCommandWebView ?: return
      val seq = command.first
      val text = org.json.JSONObject.quote(command.second)
      webView.evaluateJavascript(
        "(function(){if(window.__NEX_WAKE_AUTO_ACKED===$seq)return true;window.__NEX_WAKE_AUTO_COMMAND={seq:$seq,text:$text};window.dispatchEvent(new CustomEvent('nex-wake-auto-command',{detail:window.__NEX_WAKE_AUTO_COMMAND}));return false;})()",
      ) { result ->
        if (result == "true" && pendingWakeCommand?.first == seq) {
          pendingWakeCommand = null
          wakeCommandAttempts = 0
        }
      }
      wakeCommandAttempts++
      if (wakeCommandAttempts < 120 && pendingWakeCommand?.first == seq)
        wakeCommandHandler.postDelayed(this, 250L)
    }
  }

  private fun acceptWakeCommand(intent: Intent?) {
    val text = intent?.getStringExtra("WAKE_AUTO_COMMAND")?.trim().orEmpty()
    if (text.isEmpty()) return
    val seq = intent?.getIntExtra("WAKE_AUTO_COMMAND_SEQ", 0) ?: 0
    intent?.removeExtra("WAKE_AUTO_COMMAND")
    intent?.removeExtra("WAKE_AUTO_COMMAND_SEQ")
    pendingWakeCommand = seq to text
    wakeCommandAttempts = 0
    wakeCommandHandler.removeCallbacks(retryWakeCommand)
    wakeCommandHandler.post(retryWakeCommand)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // The UI is always dark. The default (auto) style follows the SYSTEM theme, so a
    // phone in light mode drew dark status-bar icons on the dark HUD — unreadable.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    acceptWakeCommand(intent)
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
    acceptWakeCommand(intent)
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
    wakeCommandWebView = webView
    webView.post {
      AssistInbox.paint(this)
      if (pendingWakeCommand != null) wakeCommandHandler.removeCallbacks(retryWakeCommand).also {
        wakeCommandAttempts = 0
        wakeCommandHandler.post(retryWakeCommand)
      }
    }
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
