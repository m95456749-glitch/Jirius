import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / "jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main"


class PersianWakeLifecycleContract(unittest.TestCase):
    def test_listener_cpu_lock_is_partial_and_scoped(self):
        service = (ANDROID / "java/WakeWordService.kt").read_text()
        manifest = (ANDROID / "AndroidManifest.xml").read_text()
        self.assertIn('"$packageName:wake-listening"', service)
        self.assertIn(".newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK", service)
        self.assertIn("private fun acquireListeningPower()", service)
        self.assertIn("private fun releaseListeningPower()", service)
        for lifecycle in (
            "private fun stopByUser()",
            "private fun pauseForSpeechInternal(",
            "override fun onDestroy()",
        ):
            body = service[service.index(lifecycle):]
            self.assertIn("releaseListeningPower()", body[: body.find("\n    }") + 7], lifecycle)
        self.assertIn('android:name="android.permission.WAKE_LOCK"', manifest)
        self.assertIn('android:foregroundServiceType="microphone"', manifest)
        self.assertIn('android:stopWithTask="false"', manifest)

    def test_lock_screen_entry_is_permission_gated_and_non_bypass(self):
        manifest = (ANDROID / "AndroidManifest.xml").read_text()
        service = (ANDROID / "java/WakeWordService.kt").read_text()
        activity = (ROOT / "jarvis-studio-gui/src-tauri/gen/android/app/src/main/java/com/arvo/app/MainActivity.kt").read_text()
        self.assertIn('android:name="android.permission.USE_FULL_SCREEN_INTENT"', manifest)
        self.assertIn("PendingIntent.getActivity(this, WAKE_NOTIF_ID", service)
        self.assertIn("nm.canUseFullScreenIntent()", service)
        self.assertIn("builder.setFullScreenIntent(entry, true)", service)
        self.assertIn("setShowWhenLocked(true)", activity)
        self.assertIn("setTurnScreenOn(true)", activity)
        self.assertIn("AssistInbox.takeWake()", activity)
        self.assertNotIn("FLAG_DISMISS_KEYGUARD", activity)


if __name__ == "__main__":
    unittest.main()
