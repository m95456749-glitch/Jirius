import csv
import hashlib
import pathlib
import tempfile
import unittest

from match_cv26_kept import match


class MatchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.kept = self.root / 'kept.csv'
        self.mirror = self.root / 'mirror'
        self.mirror.mkdir()
        (self.mirror / 'one.wav').write_bytes(b'exact bytes')
        self.provenance = {'clips': [{'id': 'sample', 'source_sha256': hashlib.sha256(b'exact bytes').hexdigest()}]}

    def tearDown(self):
        self.tmp.cleanup()

    def write_rows(self, rows, fields=('output_audio', 'source_audio', 'client_id')):
        with self.kept.open('w', newline='', encoding='utf-8') as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(rows)
        return hashlib.sha256(self.kept.read_bytes()).hexdigest()

    def test_exact_bytes_and_missing(self):
        rows = [{'output_audio': 'one.wav', 'source_audio': 'source.mp3', 'client_id': 'opaque'},
                {'output_audio': 'missing.wav', 'source_audio': 'other.mp3', 'client_id': 'other'}]
        result = match(self.kept, self.mirror, self.provenance, self.write_rows(rows))
        self.assertEqual((result['matched_count'], result['distinct_source_speaker_ids'], result['mirror_files_absent']), (1, 1, 1))
        self.assertEqual(result['matches']['sample']['client_id'], 'opaque')

    def test_ambiguous_bytes_not_matched(self):
        (self.mirror / 'two.wav').write_bytes(b'exact bytes')
        rows = [{'output_audio': p, 'source_audio': p, 'client_id': s} for p, s in [('one.wav', 'a'), ('two.wav', 'b')]]
        result = match(self.kept, self.mirror, self.provenance, self.write_rows(rows))
        self.assertEqual((result['matched_count'], result['ambiguous_count']), (0, 1))

    def test_schema_hash_and_path_fail_closed(self):
        digest = self.write_rows([{'output_audio': '../outside', 'source_audio': 'x', 'client_id': 'y'}])
        with self.assertRaises(ValueError):
            match(self.kept, self.mirror, self.provenance, digest)
        with self.assertRaises(ValueError):
            match(self.kept, self.mirror, self.provenance, '0' * 64)
        digest = self.write_rows([{'audio': 'one.wav'}], fields=('audio',))
        with self.assertRaises(ValueError):
            match(self.kept, self.mirror, self.provenance, digest)

    def test_matched_missing_id_rejected(self):
        digest = self.write_rows([{'output_audio': 'one.wav', 'source_audio': 'x', 'client_id': ''}])
        with self.assertRaises(ValueError):
            match(self.kept, self.mirror, self.provenance, digest)


if __name__ == '__main__':
    unittest.main()
