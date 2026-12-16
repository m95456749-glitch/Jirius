#!/usr/bin/env python3
"""Strip/compress ARM64 libraries BEFORE zipalign/sign; never use on final delivery.

All non-native payload bytes and their compression policy are preserved (notably
janam.wav must remain STORED for Android openRawResourceFd). Final apksigner sign
replaces the intermediate archive's obsolete signatures.
"""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


def optimize(source, output, strip):
    source, output = Path(source), Path(output)
    if source.resolve() == output.resolve():
        raise ValueError('Use a separate unsigned intermediate output')
    libraries = []
    with tempfile.TemporaryDirectory() as directory, zipfile.ZipFile(source) as original:
        if len(original.namelist()) != len(set(original.namelist())):
            raise ValueError('Duplicate APK ZIP entries')
        with zipfile.ZipFile(output, 'w', allowZip64=False, compresslevel=9) as result:
            for entry in original.infolist():
                data = original.read(entry)
                if entry.filename.startswith('lib/') and entry.filename.endswith('.so'):
                    if not entry.filename.startswith('lib/arm64-v8a/'):
                        raise ValueError('Unexpected non-ARM64 library: ' + entry.filename)
                    native = Path(directory) / 'native.so'
                    native.write_bytes(data)
                    subprocess.run([str(strip), '--strip-unneeded', str(native)], check=True)
                    stripped = native.read_bytes()
                    if not stripped.startswith(b'\x7fELF'):
                        raise ValueError('Strip did not produce an ELF library')
                    libraries.append({'name': entry.filename, 'before': len(data), 'after': len(stripped)})
                    data = stripped
                    entry.compress_type = zipfile.ZIP_DEFLATED
                result.writestr(entry, data)
    if not libraries:
        raise ValueError('No ARM64 libraries found')
    # Payload preservation check, before signing can change META-INF entries.
    with zipfile.ZipFile(source) as original, zipfile.ZipFile(output) as result:
        if original.namelist() != result.namelist():
            raise ValueError('APK entries changed')
        for entry in original.infolist():
            if not (entry.filename.startswith('lib/') and entry.filename.endswith('.so')):
                if original.read(entry.filename) != result.read(entry.filename):
                    raise ValueError('Non-native payload changed: ' + entry.filename)
    return {'input_bytes': source.stat().st_size, 'intermediate_bytes': output.stat().st_size,
            'native_libraries': libraries}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--strip', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    args.report.write_text(json.dumps(optimize(args.source, args.output, args.strip), indent=2) + '\n')
