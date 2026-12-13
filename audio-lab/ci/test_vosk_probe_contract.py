"""Offline source/manifest checks; these are not an Android build or inference."""
import json
import pathlib
import re
import unittest
import xml.etree.ElementTree as ET

CI = pathlib.Path(__file__).resolve().parent
LAB = CI.parent
PROBE = LAB / 'vosk-probe'
ANDROID = '{http://schemas.android.com/apk/res/android}'


class VoskProbeContract(unittest.TestCase):
    def test_exact_mirror_manifest(self):
        expected = json.loads((CI / 'results/vosk-mirror-file-hashes.json').read_text())['files']
        expected = {k: (v['bytes'], v['sha256']) for k, v in expected.items()
                    if k.split('/')[0] in {'am', 'conf', 'graph', 'ivector'}}
        source = (PROBE / 'src/main/java/org/arvo/voskprobe/ModelVerifier.java').read_text()
        entries = re.findall(r'\{"([^"]+)", "(\d+)", "([0-9a-f]{64})"\}', source)
        actual = {name: (int(size), digest) for name, size, digest in entries}
        self.assertEqual(len(entries), 14)
        self.assertEqual(len(actual), len(entries))
        self.assertEqual(actual, expected)
        self.assertEqual(sum(x[0] for x in actual.values()), 100717636)

    def test_separate_app_without_network_permission(self):
        root = ET.parse(PROBE / 'src/main/AndroidManifest.xml').getroot()
        permissions = {x.get(ANDROID + 'name') for x in root.findall('uses-permission')}
        self.assertEqual(permissions, {'android.permission.RECORD_AUDIO'})
        gradle = (PROBE / 'build.gradle').read_text()
        self.assertIn("applicationId 'org.arvo.voskprobe'", gradle)
        self.assertIn("abiFilters 'arm64-v8a'", gradle)
        self.assertIn('jni/arm64-v8a/libvosk.so', gradle)
        self.assertIn("include ':app', ':vosk-probe'", (LAB / 'settings.gradle').read_text())
        self.assertNotIn('implementation "', gradle)


if __name__ == '__main__':
    unittest.main()
