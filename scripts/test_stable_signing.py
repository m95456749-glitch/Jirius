import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('stable_signing', Path(__file__).with_name('verify-stable-signing.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class StableSigningTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.signing = Path(self.directory.name)
        self.certificate = b'synthetic certificate'
        self.digest = hashlib.sha256(self.certificate).hexdigest()
        (self.signing / 'certificate.sha256').write_text(self.digest)
        self.patcher = patch.object(module, 'SIGNING', self.signing)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def run_verifier(self, output):
        def command(args, **kwargs):
            return subprocess.CompletedProcess(args, 0, self.certificate if '-exportcert' in args else output)
        with patch.object(module.shutil, 'which', return_value='/tool'), patch.object(module.subprocess, 'run', side_effect=command):
            module.verify(Path('synthetic.apk'), '/apksigner')

    def test_accepts_matching_apk_certificate(self):
        self.run_verifier('Signer #1 certificate SHA-256 digest: ' + self.digest.upper() + '\nVerified using v1 scheme (JAR signing): true\nVerified using v2 scheme (APK Signature Scheme v2): true\nVerified using v3 scheme (APK Signature Scheme v3): true\n')

    def test_rejects_unrelated_debug_certificate(self):
        with self.assertRaisesRegex(ValueError, 'not signed exclusively'):
            self.run_verifier('Signer #1 certificate SHA-256 digest: ' + '0' * 64 + '\n')

    def test_rejects_missing_or_multiple_signers(self):
        for output in ['', ('Signer #1 certificate SHA-256 digest: ' + self.digest + '\n') * 2]:
            with self.assertRaisesRegex(ValueError, 'not signed exclusively'):
                self.run_verifier(output)

    def test_rejects_changed_keystore_identity(self):
        (self.signing / 'certificate.sha256').write_text('0' * 64)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            self.run_verifier('')

    def test_debug_and_release_use_the_same_versioned_key(self):
        gradle = (module.ROOT / 'jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts').read_text()
        self.assertIn('rootProject.file("signing/nex-stable-debug.keystore")', gradle)
        self.assertEqual(gradle.count('signingConfig = signingConfigs.getByName("debug")'), 1)
        self.assertEqual(gradle.count('signingConfig = signingConfigs.getByName("release")'), 1)
        self.assertIn('create("release")', gradle)
        self.assertEqual(gradle.count('enableV1Signing = true'), 2)
        self.assertEqual(gradle.count('enableV2Signing = true'), 2)
        self.assertEqual(gradle.count('enableV3Signing = true'), 2)
        self.assertNotIn('releaseKeystoreProperties', gradle)
        self.assertTrue((module.ROOT / 'jarvis-studio-gui/src-tauri/gen/android/signing/nex-stable-debug.keystore').is_file())

    def test_rejects_missing_or_disabled_signature_schemes(self):
        cert = 'Signer #1 certificate SHA-256 digest: ' + self.digest + '\n'
        for missing in ['v1', 'v2', 'v3']:
            for value in ['', 'false']:
                lines = ''.join('Verified using ' + scheme + ' scheme (test): ' +
                                (value if scheme == missing else 'true') + '\n'
                                for scheme in ['v1', 'v2', 'v3'])
                with self.subTest(missing=missing, value=value), self.assertRaisesRegex(ValueError, missing):
                    self.run_verifier(cert + lines)

    def test_android_version_bump_and_gradle_fallback_are_consistent(self):
        config = json.loads((module.ROOT / 'jarvis-studio-gui/src-tauri/tauri.conf.json').read_text())
        self.assertEqual(config['version'], '3.2.0')
        self.assertEqual(config['bundle']['android']['versionCode'], 3020022)
        gradle = (module.ROOT / 'jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts').read_text()
        self.assertIn('getProperty("tauri.android.versionCode", "3020022")', gradle)
        self.assertIn('getProperty("tauri.android.versionName", "3.2.0")', gradle)
        self.assertIn('require(versionCode == 3020022 && versionName == "3.2.0")', gradle)
