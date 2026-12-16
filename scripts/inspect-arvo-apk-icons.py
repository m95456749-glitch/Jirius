#!/usr/bin/env python3
"""Find actual PNGs in an APK that match the artwork-derived launcher resources."""
import hashlib
import io
import os
import sys
import zipfile
from pathlib import Path
from PIL import Image

apk, output = map(Path, sys.argv[1:3])
res = Path(os.environ.get('ARVO_REFERENCE_RES', 'jarvis-studio-gui/src-tauri/gen/android/app/src/main/res'))
expected = {}
for path in sorted(res.glob('mipmap-*/*.png')):
    with Image.open(path) as image:
        image = image.convert('RGBA')
        key = (image.size, hashlib.sha256(image.tobytes()).hexdigest())
        expected.setdefault(key, []).append(str(path.relative_to(res)))
found = {}
with zipfile.ZipFile(apk) as archive:
    for name in archive.namelist():
        if not name.startswith('res/') or not name.endswith('.png'):
            continue
        try:
            data = archive.read(name)
            with Image.open(io.BytesIO(data)) as image:
                image = image.convert('RGBA')
                key = (image.size, hashlib.sha256(image.tobytes()).hexdigest())
            for match in expected.get(key, []):
                found.setdefault(match, []).append(name)
                (output / 'extracted' / match.replace('/', '_')).write_bytes(data)
        except (OSError, ValueError):
            continue
for paths in expected.values():
    for path in paths:
        print(f'{path}: {", ".join(found.get(path, [])) or "NO PIXEL MATCH IN APK"}')
print(f'Matched {len(found)} of {sum(map(len, expected.values()))} source PNGs')
