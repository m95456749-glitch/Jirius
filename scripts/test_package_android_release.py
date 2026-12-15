import hashlib
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
import zipfile

from package_android_release import APK_NAME, ZIP_NAME, package, validate_archive


class AndroidDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.apk = self.root / 'gradle-generated-name.apk'
        # Synthetic APK-shaped input. Real Android signatures/zipalign are checked
        # by Android tooling in CI, not simulated by this fixture.
        with zipfile.ZipFile(self.apk, 'w') as source:
            source.writestr('AndroidManifest.xml', b'synthetic manifest')
            source.writestr('res/raw/janam.wav', b'RIFF-test-fixture')

    def test_zip32_single_root_entry_and_signed_bytes_unchanged(self):
        before = self.apk.read_bytes()
        result = package(self.apk, self.root / 'delivery')
        self.assertEqual(result.name, ZIP_NAME)
        validate_archive(result, self.apk)
        with zipfile.ZipFile(result) as archive:
            self.assertEqual(archive.namelist(), [APK_NAME])
            self.assertEqual(archive.read(APK_NAME), before)
            entry = archive.infolist()[0]
            self.assertEqual(entry.compress_type, zipfile.ZIP_STORED)
            self.assertEqual(entry.flag_bits, 0)
            self.assertEqual(entry.extra, b'')
            self.assertEqual(entry.create_system, 0)
        self.assertEqual((result.parent / APK_NAME).read_bytes(), before)
        self.assertIn(hashlib.sha256(before).hexdigest(), (result.parent / 'SHA256SUMS.txt').read_text())
        subprocess.run(['unzip', '-t', str(result)], check=True, capture_output=True)
        extracted = self.root / 'extracted'
        subprocess.run(['unzip', '-q', str(result), '-d', str(extracted)], check=True)
        self.assertEqual((extracted / APK_NAME).read_bytes(), before)

    def test_deterministic_archive(self):
        first = package(self.apk, self.root / 'first').read_bytes()
        second = package(self.apk, self.root / 'second').read_bytes()
        self.assertEqual(first, second)

    def test_rejects_nested_paths_and_extra_files(self):
        for names in ([f'folder/{APK_NAME}'], [APK_NAME, 'README.txt']):
            path = self.root / 'bad.zip'
            with zipfile.ZipFile(path, 'w') as archive:
                for name in names:
                    archive.writestr(name, b'input')
            with self.assertRaises(ValueError):
                validate_archive(path)

    def test_rejects_forced_zip64_even_for_small_payload(self):
        path = self.root / 'zip64.zip'
        with zipfile.ZipFile(path, 'w', allowZip64=True) as archive:
            with archive.open(APK_NAME, 'w', force_zip64=True) as payload:
                payload.write(b'input')
        with self.assertRaises(ValueError):
            validate_archive(path)

    def test_rejects_compressed_wrapper(self):
        path = self.root / 'compressed.zip'
        with zipfile.ZipFile(path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(APK_NAME, b'input')
        with self.assertRaises(ValueError):
            validate_archive(path)

    def test_detects_payload_corruption(self):
        path = package(self.apk, self.root / 'delivery')
        data = bytearray(path.read_bytes())
        name_length = struct.unpack_from('<H', data, 26)[0]
        data[30 + name_length + 10] ^= 0x01
        path.write_bytes(data)
        with self.assertRaises((ValueError, zipfile.BadZipFile)):
            validate_archive(path, self.apk)

    def test_rejects_invalid_input(self):
        self.apk.write_bytes(b'truncated APK')
        with self.assertRaises(ValueError):
            package(self.apk, self.root / 'delivery')

    def test_rejects_different_extracted_apk(self):
        path = package(self.apk, self.root / 'delivery')
        self.apk.write_bytes(b'different signed bytes')
        with self.assertRaises(ValueError):
            validate_archive(path, self.apk)


if __name__ == '__main__':
    unittest.main()
