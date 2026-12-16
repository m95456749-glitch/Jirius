import hashlib
import pathlib
import tempfile
import unittest
import warnings
import zipfile

from verify_vosk_archive import ROOT, verify


def spec(data):
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


class VerifyArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = pathlib.Path(self.tmp.name) / "model.zip"
        self.manifest = {"files": {"am/final.mdl": spec(b"model"), "README": spec(b"mirror readme")}}

    def make(self, entries):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.path, "w") as z:
                for name, data in entries:
                    z.writestr(name, data)
        b = self.path.read_bytes()
        return hashlib.sha256(b).hexdigest(), len(b)

    def run_check(self, entries):
        sha, size = self.make(entries)
        return verify(self.path, self.manifest, sha, size)

    def test_matching_inference_allows_readme_difference(self):
        report = self.run_check([(ROOT + "am/final.mdl", b"model"), (ROOT + "README", b"different")])
        self.assertTrue(report["inference_files_match"])
        self.assertEqual(report["optional_differences"], ["README"])

    def test_changed_missing_and_extra_fail(self):
        self.assertFalse(self.run_check([(ROOT + "am/final.mdl", b"other")])["inference_files_match"])
        self.assertFalse(self.run_check([(ROOT + "README", b"x")])["inference_files_match"])
        self.assertFalse(self.run_check([(ROOT + "am/final.mdl", b"model"), (ROOT + "am/extra", b"x")])["inference_files_match"])

    def test_archive_hash_checked_first(self):
        self.make([(ROOT + "am/final.mdl", b"model")])
        with self.assertRaises(ValueError):
            verify(self.path, self.manifest, "0" * 64, self.path.stat().st_size)

    def test_duplicate_and_unsafe_names_rejected(self):
        for entries in [[(ROOT + "am/final.mdl", b"model"), (ROOT + "am/final.mdl", b"model")],
                        [(ROOT + "../outside", b"x")], [("other/model", b"x")]]:
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                self.run_check(entries)

    def test_empty_manifest_rejected(self):
        sha, size = self.make([])
        with self.assertRaises(ValueError):
            verify(self.path, {"files": {}}, sha, size)


if __name__ == "__main__":
    unittest.main()
