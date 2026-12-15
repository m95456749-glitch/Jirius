import hashlib
import importlib.util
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
        self.run_verifier('Signer #1 certificate SHA-256 digest: ' + self.digest.upper() + '\n')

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
        self.assertEqual(gradle.count('signingConfig = signingConfigs.getByName("debug")'), 2)
        self.assertNotIn('releaseKeystoreProperties', gradle)
        self.assertTrue((module.ROOT / 'jarvis-studio-gui/src-tauri/gen/android/signing/nex-stable-debug.keystore').is_file())
