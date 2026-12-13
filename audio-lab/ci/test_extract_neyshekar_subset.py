import hashlib
import json
import pathlib
import tempfile
import unittest
import zipfile

try:
    import pyarrow as pa
    import pyarrow.parquet as pq
except ImportError:
    pa = pq = None
from extract_neyshekar_subset import extract, select, sha_file


def rows():
    return [{'id': n, 'speaker_id': f'speaker{n % 5}', 'text': f'متن {n}',
             'duration': 1.0, 'audio': {'bytes': f'original audio {n}'.encode(), 'path': None}}
            for n in range(25)]


class ExtractTests(unittest.TestCase):
    def test_select(self):
        chosen = select(rows())
        self.assertEqual(len(chosen), 20)
        self.assertEqual(len({x['speaker_id'] for x in chosen}), 5)
        self.assertEqual([x['id'] for x in chosen[:4]], [0, 5, 10, 15])
        with self.assertRaises(ValueError):
            select(rows()[:19])

    @unittest.skipIf(pa is None, 'pyarrow is not installed')
    def test_file_hash_and_byte_preservation(self):
        with tempfile.TemporaryDirectory() as d:
            source, out = pathlib.Path(d) / 'source.parquet', pathlib.Path(d) / 'subset.zip'
            pq.write_table(pa.Table.from_pylist(rows()), source)
            digest = sha_file(source)
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                extract(source, out)
            self.assertFalse(out.exists())
            report = extract(source, out, digest)
            self.assertEqual(report['source_rows'], 25)
            with zipfile.ZipFile(out) as z:
                manifest = json.loads(z.read('manifest.json'))
                self.assertEqual(manifest['source_sha256'], digest)
                for sample in manifest['samples']:
                    data = z.read(sample['audio_path'])
                    self.assertEqual(data, f"original audio {sample['id']}".encode())
                    self.assertEqual(hashlib.sha256(data).hexdigest(), sample['audio_sha256'])
            with self.assertRaises(ValueError):
                extract(source, out, digest)


if __name__ == '__main__':
    unittest.main()
