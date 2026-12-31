import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave
import zipfile

from optimize_android_apk import optimize

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android'


class GoldenStableTests(unittest.TestCase):
    def test_janam_already_lossless_compact_pcm(self):
        path = PLUGIN / 'src/main/res/raw/janam.wav'
        self.assertLess(path.stat().st_size, 100_000)
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),
                         'efb4b8369a96ca03154c8a30c3adda5885971866d8705550334e0a3476e6c02a')
        with wave.open(str(path)) as audio:
            self.assertEqual((audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()),
                             (1, 2, 24000, 'NONE'))

    def test_optimizer_preserves_assets_and_compresses_native(self):
        with tempfile.TemporaryDirectory() as directory:
            source, output = Path(directory) / 'source.apk', Path(directory) / 'unsigned.apk'
            with zipfile.ZipFile(source, 'w') as archive:
                archive.writestr('lib/arm64-v8a/test.so', b'\x7fELF' + b'x' * 10000)
                archive.writestr('res/raw/janam.wav', b'unchanged PCM')
                archive.writestr('assets/model', b'unchanged model')
            with patch('optimize_android_apk.subprocess.run') as run:
                report = optimize(source, output, '/llvm-strip')
                self.assertEqual(run.call_args.args[0][:2], ['/llvm-strip', '--strip-unneeded'])
            self.assertLess(report['intermediate_bytes'], report['input_bytes'])
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(archive.read('res/raw/janam.wav'), b'unchanged PCM')
                self.assertEqual(archive.getinfo('res/raw/janam.wav').compress_type, zipfile.ZIP_STORED)
                self.assertEqual(archive.getinfo('lib/arm64-v8a/test.so').compress_type, zipfile.ZIP_DEFLATED)

    def test_optimizer_rejects_in_place_rewrite(self):
        with self.assertRaises(ValueError):
            optimize('same.apk', 'same.apk', '/llvm-strip')

    def test_45ms_haptic_and_compressed_native_packaging(self):
        self.assertIn('DURATION_MS = 45L', (PLUGIN / 'src/main/java/WakeHaptics.kt').read_text())
        gradle = (ROOT / 'jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts').read_text()
        self.assertIn('useLegacyPackaging = true', gradle)
        self.assertIn('excludes += "/META-INF/{AL2.0,LGPL2.1}"', gradle)
        self.assertIn('strip = true', (ROOT / 'jarvis-studio-gui/src-tauri/Cargo.toml').read_text())

    def test_exact_release_designation_and_order(self):
        config = json.loads((ROOT / 'jarvis-studio-gui/src-tauri/tauri.conf.json').read_text())
        self.assertEqual((config['version'], config['bundle']['android']['versionCode']), ('3.2.82', 3020113))
        workflow = (ROOT / '.github/workflows/build-apk.yml').read_text()
        self.assertIn("bash ./gradlew :tauri-plugin-phone:testDebugUnitTest", workflow)
        self.assertIn("Gradle assembleRelease via Tauri", workflow)
        self.assertIn("npx tauri android build --apk --target aarch64", workflow)
        align = workflow.index('zipalign" -f -P 16 -v 4 "$NEX_APK" "$aligned"')
        sign = workflow.index('apksigner" sign')
        verify = workflow.index('verify --verbose --print-certs "$NEX_APK"')
        self.assertLess(workflow.index('bash ./gradlew :tauri-plugin-phone:testDebugUnitTest'), workflow.index('npx tauri android build --apk --target aarch64'))
        model_prepare = workflow.index('python3 scripts/prepare-persian-wake.py')
        android_compile = workflow.index('npx tauri android build --apk --target aarch64')
        asset_gate = workflow.index("unzip -l \"$NEX_APK\" | grep -E 'assets/.*vosk|assets/.*model'")
        publish = workflow.index('uses: actions/upload-artifact@v4')
        self.assertLess(model_prepare, android_compile)
        self.assertLess(workflow.index('bash ./gradlew :tauri-plugin-phone:testDebugUnitTest'), android_compile)
        self.assertLess(android_compile, asset_gate)
        self.assertLess(asset_gate, publish)
        self.assertNotIn('gh release create', workflow)
        self.assertNotIn('git tag', workflow)
        self.assertLess(align, sign)
        self.assertLess(sign, verify)
        self.assertIn('assets/wake-fa/am/final.mdl', workflow)
        self.assertIn('APKSizeAnomaly', workflow)
        self.assertIn('"$SIZE" -lt 85000000', workflow)
        self.assertIn('zipalign" -c -P 16 -v 4 "$NEX_APK"', workflow)
        self.assertIn('dump badging "$NEX_APK" | tee aapt2-badging.txt', workflow)
        self.assertIn('verify_android_manifest.py final-manifest.xml', workflow)
        self.assertNotIn('zip -d "$NEX_APK"', workflow)
        self.assertIn('zipalign" -f -P 16 -v 4', workflow)
        mutating_alignments = [line for line in workflow.splitlines() if 'zipalign"' in line and ' -f ' in line]
        self.assertEqual(len(mutating_alignments), 1)
        self.assertIn('zipalign" -c -v 4 "$NEX_APK"', workflow)
        self.assertIn('apksigner" sign', workflow)
        self.assertIn('--v1-signing-enabled true --v2-signing-enabled true', workflow)
        self.assertIn('--v3-signing-enabled true', workflow)
        self.assertIn('keytool -printcert -jarfile "$NEX_APK"', workflow)
        self.assertIn('Compare prior release and 3.2.82 diagnostic APK signing certificate fingerprints', workflow)
        self.assertIn('gh release download nex-arm64-3020095-52043027580', workflow)
        self.assertIn('old_cert" = "$new_cert', workflow)
        self.assertIn('NEX-3.2.82-3020113-conversation-candidate-arm64.apk', workflow)
        self.assertIn("versionCode='3020113' versionName='3\\\\.2\\\\.82'", workflow)
        self.assertIn('uses: actions/upload-artifact@v4', workflow)
        self.assertIn('npm --prefix jarvis-studio-gui run test:audio', workflow)
        self.assertIn('npm --prefix jarvis-studio-gui run test:voice', workflow)
        self.assertIn('npm --prefix jarvis-studio-gui run typecheck', workflow)
        self.assertIn('npm --prefix jarvis-studio-gui run test:voice-dryrun', workflow)
        self.assertIn('Upload verified diagnostic APK artifact (no tag or release)', workflow)
        self.assertIn("status code 429|too many requests", workflow)

    def test_strict_api34_build_and_native_extraction(self):
        import xml.etree.ElementTree as ET
        android = '{http://schemas.android.com/apk/res/android}'
        root = ET.parse(ROOT / 'jarvis-studio-gui/src-tauri/gen/android/app/src/main/AndroidManifest.xml').getroot()
        self.assertEqual(root.find('application').get(android + 'extractNativeLibs'), 'true')
        for relative in ('jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts',
                         'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/build.gradle.kts'):
            gradle = (ROOT / relative).read_text()
            self.assertIn('compileSdk = 34', gradle)
            self.assertIn('minSdk = 24', gradle)
            self.assertNotRegex(gradle, r'(?:compileSdk|targetSdk) = 3[56]')
        self.assertIn('targetSdk = 34', (ROOT / 'jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts').read_text())
