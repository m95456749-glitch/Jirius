import hashlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('prepare_wake', Path(__file__).with_name('prepare-persian-wake.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def archive(extra=None):
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as z:
        for name in ['am/final.mdl', 'conf/model.conf', 'graph/HCLr.fst', 'graph/Gr.fst']:
            z.writestr('vosk-model-small-fa-0.42/' + name, b'test')
        if extra:
            z.writestr(extra, b'invalid')
    return data.getvalue()


class PreparationTest(unittest.TestCase):
    def test_rejects_unverified_archive_without_touching_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / 'model'
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                module.prepare(archive(), output)
            self.assertFalse(output.exists())

    def test_extracts_required_model_and_commits_marker(self):
        data = archive()
        digest = hashlib.sha256(data).hexdigest()
        with tempfile.TemporaryDirectory() as tmp, patch.object(module, 'SHA256', digest):
            output = Path(tmp) / 'model'
            module.prepare(data, output)
            self.assertEqual((output / 'source-sha256').read_text().strip(), digest)
            self.assertEqual((output / 'am/final.mdl').read_bytes(), b'test')

    def test_rejects_path_traversal(self):
        data = archive('vosk-model-small-fa-0.42/../../escape')
        with tempfile.TemporaryDirectory() as tmp, patch.object(module, 'SHA256', hashlib.sha256(data).hexdigest()):
            with self.assertRaisesRegex(ValueError, 'path'):
                module.prepare(data, Path(tmp) / 'model')
