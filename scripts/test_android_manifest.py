import unittest
from verify_android_manifest import verify


class ManifestTests(unittest.TestCase):
    def manifest(self, exported='android:exported="false"', minimum=24, target=34):
        return f'''<manifest xmlns:android="http://schemas.android.com/apk/res/android">
          <uses-sdk android:minSdkVersion="{minimum}" android:targetSdkVersion="{target}"/>
          <application android:extractNativeLibs="true"><service android:name="com.jarvis.phone.WakeWordService" {exported}/></application>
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

    def test_rejects_newer_target(self):
        for target in (35, 36):
            with self.subTest(target=target), self.assertRaises(ValueError):
                verify(self.manifest(target=target))

    def test_requires_native_extraction(self):
        with self.assertRaises(ValueError):
            verify(self.manifest().replace('android:extractNativeLibs="true"', ''))

    def test_rejects_test_only_application(self):
        with self.assertRaisesRegex(ValueError, 'testOnly'):
            verify(self.manifest().replace(
                '<application ', '<application android:testOnly="true" ',
            ))

    def test_rejects_duplicate_merged_components(self):
        manifest = self.manifest()
        duplicate = '<service android:name="com.jarvis.phone.WakeWordService" android:exported="false"/>'
        with self.assertRaisesRegex(ValueError, 'Duplicate merged service'):
            verify(manifest.replace('</application>', duplicate + '</application>'))

    def test_rejects_duplicate_permissions(self):
        permission = '<uses-permission android:name="android.permission.RECORD_AUDIO"/>'
        manifest = self.manifest().replace('<uses-sdk', permission + permission + '<uses-sdk')
        with self.assertRaisesRegex(ValueError, 'Duplicate merged permissions'):
            verify(manifest)

    def test_exported_activity_requires_filter(self):
        manifest = self.manifest().replace(
            '</application>',
            '<activity android:name=".MainActivity" android:exported="true"/></application>',
        )
        with self.assertRaisesRegex(ValueError, 'no intent-filter'):
            verify(manifest)

    def test_exported_activity_with_filter_is_allowed(self):
        manifest = self.manifest().replace(
            '</application>',
            '<activity android:name=".MainActivity" android:exported="true">'
            '<intent-filter><action android:name="android.intent.action.MAIN"/></intent-filter>'
            '</activity></application>',
        )
        verify(manifest)
