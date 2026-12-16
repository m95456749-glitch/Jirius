#!/usr/bin/env python3
"""Verify actual compiled APK launcher references and pixels against supplied artwork."""
import hashlib
import importlib.util
import io
import json
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from PIL import Image

apk, aapt, report = map(Path, sys.argv[1:4])
report.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('icons', root / 'scripts/generate-arvo-android-icons.py')
icons = importlib.util.module_from_spec(spec)
spec.loader.exec_module(icons)

def dump(name, *args):
    output = subprocess.check_output([str(aapt), 'dump', *args, str(apk)], text=True) if args[0] != 'xmltree' else subprocess.check_output([str(aapt), 'dump', 'xmltree', str(apk), args[1]], text=True)
    (report / name).write_text(output)
    return output

badging = dump('apk-badging.txt', 'badging')
manifest = dump('apk-manifest.txt', 'xmltree', 'AndroidManifest.xml')
resources = dump('apk-resources.txt', '--values', 'resources')
expected_code = json.loads((root / 'jarvis-studio-gui/src-tauri/tauri.conf.json').read_text())['bundle']['android']['versionCode']
if "package: name='com.arvo.app'" not in badging or f"versionCode='{expected_code}'" not in badging or "application: label='NEX'" not in badging:
    raise RuntimeError('APK package, version code or application label is incorrect')

ids = dict(re.findall(r'spec resource (0x[0-9a-f]+) com\.arvo\.app:mipmap/(arvo_launcher(?:_round|_foreground|_background)?):', resources))
ids = {name: rid for rid, name in ids.items()}
for name in ('arvo_launcher', 'arvo_launcher_round', 'arvo_launcher_foreground', 'arvo_launcher_background'):
    if name not in ids:
        raise RuntimeError(f'missing resource: {name}')
if re.search(r'com\.arvo\.app:(?:mipmap|drawable)/ic_launcher', resources):
    raise RuntimeError('old ic_launcher resources remain in the APK')

# Check both application and launcher activity; do not mistake a resource elsewhere
# in the merged manifest for the application/launcher attribute.
app_section = manifest.split('E: application ', 1)[1]
activity_section = app_section.split('E: activity ', 1)[1]
app_attrs = app_section.split('E: activity ', 1)[0]
activity_attrs = activity_section.split('E: intent-filter ', 1)[0]
def require_attr(section, attr, resource):
    if not re.search(r'android:' + attr + r'\([^\n]*\)=@' + re.escape(ids[resource]), section):
        raise RuntimeError(f'incorrect manifest {attr}: expected {resource} ({ids[resource]})')
require_attr(app_attrs, 'icon', 'arvo_launcher')
require_attr(app_attrs, 'roundIcon', 'arvo_launcher_round')
require_attr(activity_attrs, 'icon', 'arvo_launcher')

for name in ('arvo_launcher', 'arvo_launcher_round'):
    adaptive = dump(name + '-compiled-xml.txt', 'xmltree', f'res/mipmap-anydpi-v26/{name}.xml')
    foreground = adaptive.split('E: foreground ', 1)[1].split('E: background ', 1)[0]
    background = adaptive.split('E: background ', 1)[1]
    require_attr(foreground, 'drawable', 'arvo_launcher_foreground')
    require_attr(background, 'drawable', 'arvo_launcher_background')

matches = []
with tempfile.TemporaryDirectory() as tmp:
    expected = Path(tmp)
    icons.generate(icons.SOURCE, expected)
    with zipfile.ZipFile(apk) as archive:
        for density in icons.DENSITIES:
            for suffix in ('', '_round', '_foreground', '_background'):
                name = 'arvo_launcher' + suffix + '.png'
                path = f'res/mipmap-{density}-v4/{name}'
                data = archive.read(path)
                with Image.open(io.BytesIO(data)) as actual, Image.open(expected / f'mipmap-{density}' / name) as wanted:
                    if actual.size != wanted.size or actual.convert('RGBA').tobytes() != wanted.convert('RGBA').tobytes():
                        raise RuntimeError(f'pixel mismatch for {path}')
                matches.append(path)
                if density == 'xxhdpi' and suffix in ('', '_round', '_foreground', '_background'):
                    (report / ('extracted-' + name)).write_bytes(data)

sha = hashlib.sha256()
with apk.open('rb') as stream:
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        sha.update(block)
source_sha = hashlib.sha256(icons.SOURCE.read_bytes()).hexdigest()
summary = '\n'.join([
    f'APK: {apk.name}', f'APK bytes: {apk.stat().st_size}', f'APK SHA-256: {sha.hexdigest()}',
    f'Source artwork SHA-256: {source_sha}', f'Package: com.arvo.app; label: NEX; versionCode: {expected_code}',
    'Manifest: application and activity icon = @mipmap/arvo_launcher; roundIcon = @mipmap/arvo_launcher_round',
    'Adaptive foreground/background IDs resolved to artwork-derived mipmaps for both launcher variants.',
    '20/20 packaged density PNGs match images freshly generated from the original source, pixel for pixel.',
    *matches,
]) + '\n'
(report / 'apk-icon-verification.txt').write_text(summary)
print(summary)
