import unittest
from verify_android_manifest import verify


class ManifestTests(unittest.TestCase):
    def manifest(self, exported='android:exported="false"', minimum=24, target=36):
        return f'''<manifest xmlns:android="http://schemas.android.com/apk/res/android">
          <uses-sdk android:minSdkVersion="{minimum}" android:targetSdkVersion="{target}"/>
          <application><service android:name="com.jarvis.phone.WakeWordService" {exported}/></application>
        </manifest>'''

    def test_android14(self):
        verify(self.manifest())

    def test_missing_exported(self):
        with self.assertRaises(ValueError):
            verify(self.manifest(exported=''))

    def test_excluded_android14(self):
        with self.assertRaises(ValueError):
            verify(self.manifest(minimum=35))

    def test_old_target(self):
        with self.assertRaises(ValueError):
            verify(self.manifest(target=30))
