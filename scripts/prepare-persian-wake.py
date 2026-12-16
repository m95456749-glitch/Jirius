#!/usr/bin/env python3
"""Fetch the SHA-256-pinned official Persian acoustic model, never the trial mirror.

Run before an Android build. Large generated assets are deliberately not committed.
Upstream lists vosk-model-small-fa-0.42 under Apache-2.0:
https://alphacephei.com/vosk/models
"""
import argparse
import hashlib
import io
from pathlib import Path
import shutil
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/assets/wake-fa'
URL = 'https://alphacephei.com/vosk/models/vosk-model-small-fa-0.42.zip'
SHA256 = '977cb5faa538f3a835ccfd35f5f6d8284b5c450b89c700b9bd4736b66536ad46'


def prepare(data, output=OUTPUT):
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError('Official Persian wake archive SHA-256 mismatch')
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        staging = Path(tmp) / 'model'
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for entry in archive.infolist():
                parts = Path(entry.filename).parts
                if not parts or parts[0] != 'vosk-model-small-fa-0.42' or '..' in parts:
                    raise ValueError('Unexpected model archive path')
                relative = Path(*parts[1:])
                if not parts[1:] or relative.parts[0] not in {'am', 'conf', 'graph', 'ivector', 'README'}:
                    continue
                dest = staging / relative
                if entry.is_dir():
                    dest.mkdir(parents=True, exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(archive.read(entry))
        for required in ['am/final.mdl', 'conf/model.conf', 'graph/HCLr.fst', 'graph/Gr.fst']:
            if not (staging / required).is_file():
                raise ValueError(f'Model archive missing {required}')
        (staging / 'source-sha256').write_text(SHA256 + '\n')
        if output.exists():
            shutil.rmtree(output)
        shutil.move(str(staging), output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, help='Previously downloaded official ZIP')
    args = parser.parse_args()
    if args.archive:
        data = args.archive.read_bytes()
    else:
        with urllib.request.urlopen(URL, timeout=120) as response:
            data = response.read(60_000_001)
        if len(data) > 60_000_000:
            raise SystemExit('Unexpected model archive size')
    prepare(data)
    print(f'Prepared verified Persian wake model: {OUTPUT}')
