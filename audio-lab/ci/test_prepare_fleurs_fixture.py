import hashlib
import json
import pathlib
import struct
import tempfile
import unittest
from unittest.mock import patch
import wave

import prepare_fleurs_fixture as prepare


def fake_source(first=0.5):
    fmt = struct.pack("<HHIIHH", 3, 1, 16000, 64000, 4, 32)
    pcm = struct.pack("<f", first) + bytes((152640 - 1) * 4)
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + struct.pack("<I", len(pcm)) + pcm
    return b"RIFF" + struct.pack("<I", len(body)) + body


class PrepareFixtureTests(unittest.TestCase):
    def test_conversion_manifest_and_determinism(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            source = root / "source.wav"
            data = fake_source()
            source.write_bytes(data)
            with patch.object(prepare, "SOURCE_SHA256", hashlib.sha256(data).hexdigest()):
                a = prepare.convert(source, root / "a")
                b = prepare.convert(source, root / "b")
            self.assertEqual(a, b)
            row = json.loads((root / "a" / "manifest.json").read_text(encoding="utf-8"))[0]
            self.assertEqual(row["reference"], prepare.REFERENCE)
            with wave.open(str(root / "a" / row["wav"]), "rb") as wav:
                self.assertEqual((wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()), (1, 2, 16000, 152640))
                self.assertEqual(struct.unpack("<h", wav.readframes(1))[0], 16384)

    def test_wrong_hash_rejected_before_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            source = root / "source.wav"
            source.write_bytes(fake_source())
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                prepare.convert(source, root / "out")
            self.assertFalse((root / "out").exists())

    def test_nonfinite_and_malformed_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            for data in (fake_source(float("nan")), fake_source()[:-1]):
                source = root / "source.wav"
                source.write_bytes(data)
                with patch.object(prepare, "SOURCE_SHA256", hashlib.sha256(data).hexdigest()):
                    with self.assertRaises(ValueError):
                        prepare.convert(source, root / "out")
            self.assertFalse((root / "out").exists())


if __name__ == "__main__":
    unittest.main()
