import copy
import unittest

from compare_stt import compare


def report(name="one"):
    return {"engine": name, "load_seconds": 1, "peak_rss_kib_linux": 200,
            "results": [{"id": "a", "wav_sha256": "a" * 64, "reference": "کِتاب",
                         "hypothesis": "كتاب", "audio_seconds": 2, "decode_seconds": 1}]}


class CompareTests(unittest.TestCase):
    def test_shared_scoring_and_timing(self):
        a, b = report("A"), report("B")
        b["results"][0]["hypothesis"] = "کتاب دیگری"
        result = compare(a, b)
        self.assertEqual(result["summary"]["first"]["word_errors"], 0)
        self.assertEqual(result["summary"]["second"]["word_errors"], 1)
        self.assertEqual(result["summary"]["first"]["real_time_factor"], .5)

    def test_different_inputs_never_compare(self):
        for field, value in [("wav_sha256", "b" * 64), ("reference", "دیگر"), ("audio_seconds", 3), ("id", "b")]:
            a, b = report(), report()
            b["results"][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                compare(a, b)

    def test_invalid_hash_and_timing_are_rejected(self):
        for field, value in [("wav_sha256", "z" * 64), ("decode_seconds", -1), ("audio_seconds", float("nan"))]:
            a = report()
            a["results"][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                compare(a, report())

    def test_duplicate_id_is_rejected(self):
        a = report()
        a["results"].append(copy.deepcopy(a["results"][0]))
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            compare(a, report())


if __name__ == "__main__":
    unittest.main()
