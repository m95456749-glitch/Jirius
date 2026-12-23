import hashlib
import importlib.util
import json
import struct
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('stable_signing', Path(__file__).with_name('verify-stable-signing.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def make_jks(certificate, alias='androiddebugkey', password='android'):
    def utf(value):
        raw = value.encode('utf-8')
        return struct.pack('>H', len(raw)) + raw

    body = b''.join((
        struct.pack('>III', 0xFEEDFEED, 2, 1),
        struct.pack('>I', 1), utf(alias), bytes(8),
        struct.pack('>I', len(b'encrypted test key')), b'encrypted test key',
        struct.pack('>I', 1), utf('X.509'), struct.pack('>I', len(certificate)), certificate,
    ))
    digest = hashlib.sha1(password.encode('utf-16-be') + b'Mighty Aphrodite' + body).digest()
    return body + digest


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
        self.digest_patcher = patch.object(module, 'PINNED_CERT_SHA256', self.digest)
        self.digest_patcher.start()
        self.addCleanup(self.digest_patcher.stop)

    def run_verifier(self, output):
        calls = []
        def command(args, **kwargs):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, output)
        with patch.object(module, 'pinned_jks_certificate', return_value=self.certificate), \
             patch.object(module.subprocess, 'run', side_effect=command):
            module.verify(Path('synthetic.apk'), '/apksigner', '/zipalign')
        self.assertEqual(calls[-2], ['/zipalign', '-c', '-v', '4', 'synthetic.apk'])
        self.assertEqual(calls[-1], ['/zipalign', '-c', '-P', '16', '-v', '4', 'synthetic.apk'])

    def test_python_jks_parser_checks_integrity_and_extracts_alias_certificate(self):
        path = self.signing / 'test.keystore'
        path.write_bytes(make_jks(self.certificate))
        self.assertEqual(module.pinned_jks_certificate(path, 'android', 'androiddebugkey'), self.certificate)
        with self.assertRaisesRegex(ValueError, 'integrity check failed'):
            module.pinned_jks_certificate(path, 'wrong', 'androiddebugkey')
        with self.assertRaisesRegex(ValueError, 'no X.509'):
            module.pinned_jks_certificate(path, 'android', 'other-alias')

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

    def test_allows_only_benign_meta_inf_service_warnings_with_full_signing(self):
        output = ('Signer #1 certificate SHA-256 digest: ' + self.digest + '\n'
                  'Verified using v1 scheme (JAR signing): true\n'
                  'Verified using v2 scheme (APK Signature Scheme v2): true\n'
                  'Verified using v3 scheme (APK Signature Scheme v3): true\n'
                  'WARNING: META-INF/services/T3.x not protected by signature. Unauthorized modifications to this JAR entry will not be detected. Delete or move the entry outside of META-INF/.\n')
        self.run_verifier(output)

    def test_allows_warning_targets_under_meta_inf(self):
        output = ('Signer #1 certificate SHA-256 digest: ' + self.digest + '\n'
                  'Verified using v1 scheme (JAR signing): true\n'
                  'Verified using v2 scheme (APK Signature Scheme v2): true\n'
                  'Verified using v3 scheme (APK Signature Scheme v3): true\n'
                  'WARNING: META-INF/build.properties not protected by signature. Unauthorized modifications to this JAR entry will not be detected. Delete or move the entry outside of META-INF/.\n')
        self.run_verifier(output)

    def test_rejects_warning_target_outside_meta_inf(self):
        output = ('Signer #1 certificate SHA-256 digest: ' + self.digest + '\n'
                  'Verified using v1 scheme (JAR signing): true\n'
                  'Verified using v2 scheme (APK Signature Scheme v2): true\n'
                  'Verified using v3 scheme (APK Signature Scheme v3): true\n'
                  'WARNING: assets/config.json not protected by signature. Unauthorized modifications to this JAR entry will not be detected. Delete or move the entry outside of META-INF/.\n')
        with self.assertRaisesRegex(ValueError, 'outside META-INF'):
            self.run_verifier(output)

    def test_android_version_bump_and_gradle_fallback_are_consistent(self):
        config = json.loads((module.ROOT / 'jarvis-studio-gui/src-tauri/tauri.conf.json').read_text())
        self.assertEqual(config['version'], '3.2.45')
        self.assertEqual(config['bundle']['android']['versionCode'], 3020076)
        gradle = (module.ROOT / 'jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts').read_text()
        self.assertIn('getProperty("tauri.android.versionCode", "3020076")', gradle)
        self.assertIn('getProperty("tauri.android.versionName", "3.2.45")', gradle)
        self.assertIn('require(versionCode == 3020076 && versionName == "3.2.45")', gradle)
