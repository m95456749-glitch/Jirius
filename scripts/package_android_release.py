#!/usr/bin/env python3
"""Package an already signed APK without changing a byte; no Zip64 or wrapper ZIP.

Publish the resulting files as direct release assets, NOT as a ZIP inside an
upload-artifact ZIP. GitHub Actions' outer ZIP format is controlled by GitHub.
"""
import argparse
import hashlib
from pathlib import Path
import shutil
import struct
import zipfile

APK_NAME = 'NEX-arm64-release.apk'
ZIP_NAME = 'NEX-arm64-release.zip'


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def validate_archive(path, expected_apk=None):
    """Validate ZIP32 central/local headers as well as CRC and exact payload."""
    path = Path(path)
    with zipfile.ZipFile(path) as archive:
        if archive.namelist() != [APK_NAME]:
            raise ValueError('ZIP must contain exactly one root-level ' + APK_NAME)
        entry = archive.infolist()[0]
        if (entry.compress_type != zipfile.ZIP_STORED or entry.flag_bits != 0
                or entry.extra or entry.comment or archive.comment
                or entry.extract_version > 20 or entry.header_offset != 0):
            raise ValueError('Unsupported ZIP method, flags, metadata or version')
        if max(entry.file_size, entry.compress_size, archive.start_dir) >= 0xFFFFFFFF:
            raise ValueError('ZIP64-sized payload is forbidden')
        with path.open('rb') as source:
            header = source.read(30)
            fields = struct.unpack('<IHHHHHIIIHH', header)
            if (fields[0] != 0x04034B50 or fields[1] > 20 or fields[2] != 0
                    or fields[3] != 0 or fields[7] == 0xFFFFFFFF
                    or fields[8] == 0xFFFFFFFF or fields[10] != 0):
                raise ValueError('Invalid or Zip64 local header')
            source.seek(-22, 2)
            eocd = struct.unpack('<IHHHHIIH', source.read(22))
            if (eocd[0] != 0x06054B50 or eocd[1:5] != (0, 0, 1, 1)
                    or eocd[7] != 0 or eocd[6] + eocd[5] != path.stat().st_size - 22):
                raise ValueError('Nonstandard/multidisk/Zip64 end-of-central-directory')
        if archive.testzip() is not None:
            raise ValueError('ZIP CRC verification failed')
        if expected_apk is not None:
            h = hashlib.sha256()
            with archive.open(entry) as payload:
                for chunk in iter(lambda: payload.read(1024 * 1024), b''):
                    h.update(chunk)
            if h.hexdigest() != digest(expected_apk):
                raise ValueError('Packaged APK differs from the signed input')


def package(apk, output):
    apk, output = Path(apk), Path(output)
    # Refuse invalid/truncated source ZIPs. Signature verification and zipalign
    # checks are performed by Android build tools before and after this function.
    if not zipfile.is_zipfile(apk):
        raise ValueError('Input is not an APK/ZIP')
    with zipfile.ZipFile(apk) as source:
        if source.testzip() is not None or 'AndroidManifest.xml' not in source.namelist():
            raise ValueError('Invalid APK contents or CRC')
    output.mkdir(parents=True, exist_ok=True)
    target = output / APK_NAME
    if apk.resolve() != target.resolve():
        shutil.copyfile(apk, target)
    if digest(apk) != digest(target):
        raise ValueError('APK copy changed signed bytes')
    result = output / ZIP_NAME
    info = zipfile.ZipInfo(APK_NAME, (1980, 1, 1, 0, 0, 0))
    info.create_system = 0  # DOS-compatible entry, no Unix symlink semantics.
    info.external_attr = 0x20
    info.compress_type = zipfile.ZIP_STORED
    info.file_size = target.stat().st_size
    with zipfile.ZipFile(result, 'w', compression=zipfile.ZIP_STORED, allowZip64=False) as archive:
        with target.open('rb') as source, archive.open(info, 'w', force_zip64=False) as payload:
            shutil.copyfileobj(source, payload, 1024 * 1024)
    validate_archive(result, target)
    (output / 'SHA256SUMS.txt').write_text(''.join(
        f'{digest(path)}  {path.name}\n' for path in (target, result)), encoding='ascii')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('apk', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    print(package(args.apk, args.output))
