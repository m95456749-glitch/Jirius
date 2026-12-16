#!/usr/bin/env python3
"""Package the already-present, hash-pinned mirror for the experimental WebView build.

No network access; never add output or model to git. Identity to the official archive
and all redistribution rights remain unverified. Intended for a private trial only.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / 'audio-lab/ci/results/vosk-mirror-file-hashes.json'
OUTPUT = ROOT / 'jarvis-studio-gui/public/vosk/fa-model.tar.gz'


def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model_dir', type=Path)
    args = parser.parse_args()
    model = args.model_dir.resolve(strict=True)
    entries = json.loads(MANIFEST.read_text())['files']
    entries = {k: v for k, v in entries.items() if k.split('/')[0] in {'am', 'conf', 'graph', 'ivector'}}
    if len(entries) != 14:
        raise SystemExit('Unexpected inference file manifest')
    for name, metadata in entries.items():
        file = (model / name).resolve(strict=True)
        if not file.is_relative_to(model) or not file.is_file() or file.stat().st_size != metadata['bytes'] or sha256(file) != metadata['sha256']:
            raise SystemExit(f'Model file does not match mirror: {name}')
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=OUTPUT.parent, delete=False) as temp:
        temp_path = Path(temp.name)
        try:
            with gzip.GzipFile(fileobj=temp, mode='wb', mtime=0, filename='') as zipped:
                with tarfile.open(fileobj=zipped, mode='w|') as archive:
                    # Explicit parent directories keep extraction/IDBFS consistent.
                    directories = {str(Path(name).parent) for name in entries}
                    directories |= {str(parent) for name in entries for parent in Path(name).parents if str(parent) != '.'}
                    for name in sorted(directories, key=lambda p: (p.count('/'), p)):
                        info = tarfile.TarInfo('model/' + name + '/')
                        info.type = tarfile.DIRTYPE
                        info.mode = 0o755
                        info.mtime = 0
                        archive.addfile(info)
                    for name in sorted(entries):
                        path = model / name
                        info = archive.gettarinfo(str(path), arcname='model/' + name)
                        info.uid = info.gid = info.mtime = 0
                        info.mode = 0o644
                        info.uname = info.gname = ''
                        with path.open('rb') as source:
                            archive.addfile(info, source)
        except BaseException:
            temp_path.unlink(missing_ok=True)
            raise
    temp_path.replace(OUTPUT)
    print(f'{OUTPUT}: {OUTPUT.stat().st_size} bytes; SHA-256 {sha256(OUTPUT)}')
    print('Matches the pinned mirror manifest, not proof of official model origin.')


if __name__ == '__main__':
    main()
