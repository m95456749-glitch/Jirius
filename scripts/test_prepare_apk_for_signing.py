import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

SCRIPT = Path(__file__).with_name('prepare-apk-for-signing.py')
SPEC = importlib.util.spec_from_file_location('prepare_apk_for_signing', SCRIPT)
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class PrepareApkForSigningTest(unittest.TestCase):
    def test_moves_non_runtime_meta_inf_preserves_services_and_drops_stale_signatures(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'unsigned.apk'
            output = Path(directory) / 'prepared.apk'
            entries = {
                'AndroidManifest.xml': b'manifest',
                'classes.dex': b'dex',
                'META-INF/MANIFEST.MF': b'old manifest digest',
                'META-INF/ANDROID.SF': b'old signature file',
                'META-INF/ANDROID.RSA': b'old signing block',
                'META-INF/FastDoubleParser-LICENSE': b'license text',
                'META-INF/app-metadata.properties': b'build metadata',
                'META-INF/services/example.Provider': b'provider.impl',
            }
            with zipfile.ZipFile(source, 'w') as archive:
                for name, content in entries.items():
                    archive.writestr(name, content)

            counts = module.prepare(source, output)
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(archive.read('AndroidManifest.xml'), b'manifest')
                self.assertEqual(archive.read('classes.dex'), b'dex')
                self.assertEqual(archive.read('assets/nex-meta-inf/FastDoubleParser-LICENSE'), b'license text')
                self.assertEqual(archive.read('assets/nex-meta-inf/app-metadata.properties'), b'build metadata')
                self.assertEqual(archive.read('META-INF/services/example.Provider'), b'provider.impl')
                self.assertNotIn('META-INF/MANIFEST.MF', archive.namelist())
                self.assertNotIn('META-INF/ANDROID.SF', archive.namelist())
                self.assertNotIn('META-INF/ANDROID.RSA', archive.namelist())
                self.assertEqual(len(archive.namelist()), len(set(archive.namelist())))
            self.assertEqual(counts, {'preserved': 3, 'relocated': 2, 'old_signatures_removed': 3})

    def test_rejects_in_place_rewrite(self):
        with tempfile.TemporaryDirectory() as directory:
            apk = Path(directory) / 'same.apk'
            with zipfile.ZipFile(apk, 'w') as archive:
                archive.writestr('classes.dex', b'dex')
            with self.assertRaisesRegex(ValueError, 'paths must differ'):
                module.prepare(apk, apk)

    def test_rejects_duplicate_entry_names(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'duplicates.apk'
            output = Path(directory) / 'prepared.apk'
            with zipfile.ZipFile(source, 'w') as archive:
                archive.writestr('classes.dex', b'one')
                archive.writestr('classes.dex', b'two')
            with self.assertRaisesRegex(ValueError, 'duplicate ZIP entry'):
                module.prepare(source, output)
