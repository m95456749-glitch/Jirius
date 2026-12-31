"""Unit tests for persian_stt_eval.py (NEX-M6-01 C).

They use short text-only pairs to check the metrics and the error classes. They say nothing
about on-device Persian accuracy: that needs consented real clips and is reported separately.
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import persian_stt_eval as ev  # noqa: E402

SCRIPT = HERE / "persian_stt_eval.py"


class MetricTest(unittest.TestCase):
    def test_yk_variant_is_orthography_not_a_word_error(self):
        ref, raw = "کتاب خوب است", "كتاب خوب است"  # Arabic kaf / yeh in the raw hypothesis
        self.assertGreater(ev.cer(ref, raw), 0)
        self.assertEqual(ev.cer(ref, ev.normalize_yk(raw)), 0)
        self.assertEqual(ev.classify(ref, raw), ["orthography_yk"])

    def test_digits_are_compared_after_digit_normalization_only(self):
        ref, raw = "ساعت ۱۲۳", "ساعت 123"
        self.assertGreater(ev.cer(ref, raw), 0)
        self.assertEqual(ev.cer(ev.normalize_digits(ref), ev.normalize_digits(raw)), 0)
        self.assertEqual(ev.classify(ref, raw), ["digit_script"])

    def test_number_value_error_is_classified_as_number(self):
        ref, raw = "ساعت ۱۲۳", "ساعت ۱۲۴"
        self.assertEqual(ev.classify(ref, raw), ["number"])

    def test_word_deletion_and_insertion_are_counted(self):
        ref = "من امروز به خانه می روم"
        self.assertEqual(ev.word_counts(ref, "من امروز خانه می روم"), {"sub": 0, "ins": 0, "del": 1})
        self.assertEqual(ev.word_counts(ref, "من امروز به خانه می روم فردا"), {"sub": 0, "ins": 1, "del": 0})
        self.assertIn("word_del", ev.classify(ref, "من امروز خانه می روم"))

    def test_zwnj_is_kept_and_compared(self):
        ref, raw = "می‌روم", "میروم"  # ZWNJ removed in the raw text
        self.assertGreater(ev.cer(ref, raw), 0)
        self.assertIn("zwnj", ev.classify(ref, raw))

    def test_english_control_has_no_persian_only_changes(self):
        ref, raw = "turn on the light", "turn on the light"
        self.assertEqual(ev.wer(ref, raw), 0)
        self.assertEqual(ev.classify(ref, raw), [])
        self.assertEqual(ev.normalize_yk(raw), raw)

    def test_identical_text_has_zero_error_everywhere(self):
        self.assertEqual(ev.cer("سلام نکس", "سلام نکس"), 0)
        self.assertEqual(ev.wer("سلام نکس", "سلام نکس"), 0)


class CliTest(unittest.TestCase):
    def run_cli(self, rows, extra=()):
        tmp = Path(tempfile.mkdtemp())
        manifest = tmp / "manifest.jsonl"
        manifest.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
        proc = subprocess.run([sys.executable, str(SCRIPT), str(manifest), *extra],
                              capture_output=True, text=True, encoding="utf-8")
        return proc

    def test_consented_clip_without_consent_reference_is_refused(self):
        proc = self.run_cli([{"id": "c1", "lang": "fa", "source": "consented_clip",
                              "reference": "سلام", "hypothesis_raw": "سلام"}])
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("consent_ref", proc.stderr)

    def test_default_output_has_no_transcript_text(self):
        proc = self.run_cli([{"id": "s1", "lang": "fa", "source": "synthetic",
                              "reference": "سلام نکس امروز هوا خوب است", "hypothesis_raw": "سلام نکس امروز هوا خوب"}])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertNotIn("هوا خوب است", proc.stdout + proc.stderr)
        report = json.loads(proc.stdout)
        self.assertEqual(report["status"], "PRE_EVALUATION_HARNESS_READY")
        self.assertTrue(report["synthetic_only"])
        self.assertEqual(report["by_language"]["fa"]["clips"], 1)

    def test_status_is_not_a_quality_claim_without_real_clips(self):
        proc = self.run_cli([{"id": "e1", "lang": "en", "source": "synthetic",
                              "reference": "turn on the light", "hypothesis_raw": "turn on the light"}])
        report = json.loads(proc.stdout)
        self.assertNotEqual(report["status"], "PERSIAN_ACCURACY_MEASURED")
        self.assertEqual(report["by_language"]["en"]["wer_raw"], 0)


if __name__ == "__main__":
    unittest.main()
