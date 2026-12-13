import copy
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave

from prepare_sokhan_cv import prepare
from summarize_sokhan_cv import summarize
from test_compare_stt import report


def fake_data():
    f = io.BytesIO()
    with wave.open(f, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(b"\x00\x01" * 24)
    return f.getvalue()


class PreparationTests(unittest.TestCase):
    def test_37_fixtures_unchanged_and_speaker_unknown(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo, dest = root / "repo", root / "out"
            clips = repo / "benchmarks/data/clips"
            clips.mkdir(parents=True)
            raw = fake_data()
            text = "audio_file|reference\n" + "".join(f"clips/{i}.wav|سلام، دنيا {i}\n" for i in range(37))
            (clips.parent / "manifest.csv").write_text(text, encoding="utf-8")
            objects = {"benchmarks/data/manifest.csv": text.encode()}
            for i in range(37):
                (clips / f"{i}.wav").write_bytes(raw)
                objects[f"benchmarks/data/clips/{i}.wav"] = raw
            with patch("prepare_sokhan_cv.committed", side_effect=lambda _repo, path: objects[path]):
                provenance = prepare(repo, dest)
                self.assertEqual(len(provenance["clips"]), 37)
                self.assertTrue(all(r["speaker_id"] is None for r in provenance["clips"]))
                self.assertEqual(json.loads((dest / "manifest.json").read_text())[0]["reference"], "سلام، دنيا 0")
                with wave.open(str(dest / "0-16k.wav"), "rb") as w:
                    self.assertEqual((w.getframerate(), w.getnframes()), (16000, 16))
                (clips / "0.wav").write_bytes(b"modified")
                with self.assertRaisesRegex(ValueError, "Changed source"):
                    prepare(repo, dest)


class DurationTests(unittest.TestCase):
    def test_counts_and_mismatch_guards(self):
        a, b = report("a"), report("b")
        provenance = {"clips": [{"id": "a", "wav_sha256": "a" * 64, "reference": "کِتاب",
                                  "audio_seconds": 2, "speaker_id": None, "duration_group": "short_le_4s"}]}
        result = summarize(a, b, provenance)
        self.assertEqual(result["duration_groups"]["short_le_4s"]["engines"]["first"]["wer"], 0)
        for key, value in (("speaker_id", "guessed"), ("wav_sha256", "b" * 64), ("reference", "تغییر"),
                           ("duration_group", "longer_gt_4s")):
            bad = copy.deepcopy(provenance)
            bad["clips"][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                summarize(a, b, bad)


if __name__ == "__main__":
    unittest.main()
