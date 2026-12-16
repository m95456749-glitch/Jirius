import copy
import unittest

from group_matched_stt import summarize
from test_compare_stt import report


class GroupTests(unittest.TestCase):
    def setUp(self):
        self.a, self.b = report("A"), report("B")
        for r in (self.a, self.b):
            other = copy.deepcopy(r["results"][0])
            other.update(id="b", reference="کتاب دوم", hypothesis="کتاب", wav_sha256="b" * 64)
            r["results"].append(other)
        self.meta = [{"id": "a", "speaker_id": "s1", "register": "unknown"},
                     {"id": "b", "speaker_id": "s2", "register": "colloquial"}]

    def test_pooled_and_group_counts(self):
        result = summarize(self.a, self.b, self.meta)
        self.assertEqual(result["overall"]["first"]["word_errors"], 1)
        self.assertEqual(result["groups"]["speaker_id"]["s2"]["engines"]["first"]["wer"], .5)
        self.assertEqual(result["groups"]["register"]["unknown"]["ids"], ["a"])

    def test_missing_duplicate_or_invalid_metadata_rejected(self):
        for bad in (self.meta[:1], self.meta + [self.meta[0]],
                    [{**self.meta[0], "register": "guess"}, self.meta[1]],
                    [{**self.meta[0], "speaker_id": ""}, self.meta[1]]):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                summarize(self.a, self.b, bad)

    def test_mismatched_audio_is_rejected(self):
        self.b["results"][0]["wav_sha256"] = "f" * 64
        with self.assertRaisesRegex(ValueError, "mismatched"):
            summarize(self.a, self.b, self.meta)


if __name__ == "__main__":
    unittest.main()
