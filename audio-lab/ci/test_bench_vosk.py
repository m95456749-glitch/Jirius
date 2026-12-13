import json
import pathlib
import tempfile
import unittest
import wave
import types
from unittest.mock import patch

import bench_vosk


class VoskInputTests(unittest.TestCase):
    def test_manifest_rejects_duplicates_and_empty_reference(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "manifest.json"
            row = {"id": "x", "wav": "x.wav", "reference": "کتاب"}
            path.write_text(json.dumps([row, row]), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unique"):
                bench_vosk.load_manifest(path)
            row["reference"] = "ِ"
            path.write_text(json.dumps([row]), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Empty normalized reference"):
                bench_vosk.load_manifest(path)

    def test_wav_requires_mono_pcm16_16khz_nonempty(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "a.wav"
            for channels, rate, frames, valid in [(1, 16000, 160, True), (2, 16000, 160, False),
                                                   (1, 48000, 160, False), (1, 16000, 0, False)]:
                with wave.open(str(path), "wb") as out:
                    out.setnchannels(channels)
                    out.setsampwidth(2)
                    out.setframerate(rate)
                    out.writeframes(b"\0\0" * frames * channels)
                if valid:
                    self.assertAlmostEqual(bench_vosk.inspect_wave(path), 0.01)
                else:
                    with self.assertRaises(ValueError):
                        bench_vosk.inspect_wave(path)

    def test_benchmark_combines_segment_and_final_and_scores(self):
        class FakeRecognizer:
            def __init__(self, model, rate):
                self.calls = 0
                assert rate == 16000

            def AcceptWaveform(self, data):
                self.calls += 1
                return self.calls == 1

            def Result(self):
                return json.dumps({"text": "سلام"})

            def FinalResult(self):
                return json.dumps({"text": "دنیا"})

        fake = types.SimpleNamespace(KaldiRecognizer=FakeRecognizer, Model=lambda path: object(),
                                     SetLogLevel=lambda level: None)
        with tempfile.TemporaryDirectory() as tmp, patch.dict("sys.modules", {"vosk": fake}):
            root = pathlib.Path(tmp)
            with wave.open(str(root / "a.wav"), "wb") as out:
                out.setnchannels(1); out.setsampwidth(2); out.setframerate(16000)
                out.writeframes(b"\0\0" * 4500)
            manifest = root / "manifest.json"
            manifest.write_text(json.dumps([{"id": "a", "wav": "a.wav", "reference": "سلام دنیا"}]), encoding="utf-8")
            report = bench_vosk.benchmark(manifest, root / "model")
            self.assertEqual(report["results"][0]["hypothesis"], "سلام دنیا")
            self.assertEqual(report["summary"]["wer"], 0)
            self.assertEqual(report["summary"]["cer"], 0)
            self.assertEqual(len(report["results"][0]["wav_sha256"]), 64)

    def test_real_counts_strip_marks_but_do_not_conflate_spacing(self):
        self.assertEqual(bench_vosk.counts("کِتاب", "كتاب", True)["word_errors"], 0)
        self.assertEqual(bench_vosk.counts("روان‌شناسی", "روانشناسی", True)["word_errors"], 2)
        self.assertEqual(bench_vosk.counts("روان‌شناسی", "روانشناسی", True)["char_errors"], 0)


if __name__ == "__main__":
    unittest.main()
