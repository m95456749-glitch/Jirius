#!/usr/bin/env python3
"""Check the intentionally public NEX community-build identity; optionally verify an APK."""
import argparse
import hashlib
import hmac
from pathlib import Path
import re
import shutil
import struct
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SIGNING = ROOT / 'jarvis-studio-gui/src-tauri/gen/android/signing'
JKS_MAGIC = 0xFEEDFEED
JKS_INTEGRITY_PHRASE = b'Mighty Aphrodite'
PINNED_CERT_SHA256 = '473f64029e4a3d32672f8ad61658cdc0cf7ea73b4dad2ccb6939955f14483f12'


def pinned_jks_certificate(keystore: Path, password: str, alias_wanted: str) -> bytes:
    """Read and integrity-check a JKS certificate using only the Python stdlib.

    JKS stores the X.509 chain in cleartext even though the private-key blob is
    encrypted. Its trailing SHA-1 integrity digest is keyed with the store
    password, as specified by the JKS format.
    """
    data = keystore.read_bytes()
    offset = 0

    def take(length):
        nonlocal offset
        if length < 0 or offset + length > len(data):
            raise ValueError('Truncated or malformed JKS keystore')
        result = data[offset:offset + length]
        offset += length
        return result

    def u2():
        return struct.unpack('>H', take(2))[0]

    def u4():
        return struct.unpack('>I', take(4))[0]

    def read_utf():
        try:
            return take(u2()).decode('utf-8')
        except UnicodeDecodeError as error:
            raise ValueError('Unsupported alias/certificate encoding in JKS') from error

    if u4() != JKS_MAGIC or u4() not in (1, 2):
        raise ValueError('Signing keystore is not a supported JKS file')
    entry_count = u4()
    found = None
    for _ in range(entry_count):
        tag = u4()
        alias = read_utf()
        take(8)  # creation timestamp
        if tag == 1:  # PrivateKeyEntry: skip encrypted key, read X.509 chain
            take(u4())
            chain_count = u4()
            for chain_index in range(chain_count):
                cert_type = read_utf()
                cert = take(u4())
                if alias == alias_wanted and chain_index == 0 and cert_type == 'X.509':
                    found = cert
        elif tag == 2:  # TrustedCertificateEntry
            cert_type = read_utf()
            cert = take(u4())
            if alias == alias_wanted and cert_type == 'X.509':
                found = cert
        else:
            raise ValueError(f'Unsupported JKS entry type: {tag}')

    body_end = offset
    stored_digest = take(20)
    if offset != len(data):
        raise ValueError('Trailing data in signing JKS keystore')
    integrity_key = password.encode('utf-16-be') + JKS_INTEGRITY_PHRASE
    calculated_digest = hashlib.sha1(integrity_key + data[:body_end]).digest()
    if not hmac.compare_digest(stored_digest, calculated_digest):
        raise ValueError('Signing JKS integrity check failed (wrong password or damaged file)')
    if found is None:
        raise ValueError(f'Alias {alias_wanted!r} has no X.509 signing certificate')
    return found


def verify(apk=None, apksigner=None, zipalign=None):
    expected = (SIGNING / 'certificate.sha256').read_text().strip().lower()
    if expected != PINNED_CERT_SHA256:
        raise ValueError('Pinned signing certificate digest does not match the required release identity')
    # The JKS certificate and password are intentionally public community-build inputs.
    certificate = pinned_jks_certificate(
        SIGNING / 'nex-stable-debug.keystore', 'android', 'androiddebugkey')
    if hashlib.sha256(certificate).hexdigest() != expected:
        raise ValueError('Versioned keystore does not match the pinned NEX certificate')
    if apk:
        tool = str(apksigner) if apksigner else shutil.which('apksigner')
        if not tool:
            raise ValueError('Supply --apksigner or put Android apksigner on PATH')
        legacy = subprocess.run([tool, 'verify', '--verbose', '--print-certs', '--min-sdk-version', '23', str(apk)],
                                check=True, capture_output=True, text=True)
        legacy_output = legacy.stdout + "\n" + (legacy.stderr or "")
        digests = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([a-fA-F0-9:]+)\s*$',
                             legacy_output, re.MULTILINE)
        if len(digests) != 1 or digests[0].replace(':', '').lower() != expected:
            raise ValueError(f'APK is not signed exclusively with the pinned NEX certificate: expected={expected}, found={digests}, output={legacy_output}')
        # API 23 exercises v1 compatibility; API 24 is the APK's actual minimum and
        # confirms v2/v3 verification on the supported platform range.
        modern = subprocess.run([tool, 'verify', '--verbose', '--print-certs', '--min-sdk-version', '24', str(apk)],
                                check=True, capture_output=True, text=True)
        modern_output = modern.stdout + "\n" + (modern.stderr or "")
        for scheme, output in (('v1', legacy_output), ('v2', legacy_output), ('v3', legacy_output),
                               ('v2', modern_output), ('v3', modern_output)):
            if not re.search(r'^Verified using ' + scheme + r' scheme[^\r\n]*:\s*true\s*$', output, re.MULTILINE):
                raise ValueError('APK signature scheme ' + scheme + ' is missing or not verified')
        # v2/v3 authenticate the whole APK. apksig may still report v1 warnings
        # for META-INF entries; permit only warnings with an unambiguous target
        # strictly beneath META-INF/.
        for output in (legacy_output, modern_output):
            warnings = [line.strip() for line in output.splitlines()
                        if re.match(r'^\s*WARNINGS?:|^WARNING:', line, re.IGNORECASE)]
            for warning in warnings:
                match = re.fullmatch(
                    r'WARNING:\s*(.+?) not protected by signature\. Unauthorized modifications to this JAR entry will not be detected\. Delete or move the entry outside of META-INF/\.',
                    warning)
                if not match:
                    raise ValueError('Unrecognized apksigner warning for final APK: ' + warning)
                target = match.group(1)
                parts = target.split('/')
                if (not target.startswith('META-INF/') or chr(92) in target
                        or any(part in ('', '.', '..') for part in parts)):
                    raise ValueError('apksigner warning targets content outside META-INF: ' + warning)
        aligner = str(zipalign) if zipalign else shutil.which('zipalign')
        if not aligner:
            raise ValueError('Supply --zipalign or put Android zipalign on PATH')
        standard_alignment = subprocess.run([aligner, '-c', '-v', '4', str(apk)],
                                            check=True, capture_output=True, text=True)
        print((standard_alignment.stdout or '').strip())
        page_alignment = subprocess.run([aligner, '-c', '-P', '16', '-v', '4', str(apk)],
                                        check=True, capture_output=True, text=True)
        print((page_alignment.stdout or '').strip())
    print('PASS: persistent NEX certificate SHA-256 ' + expected)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', type=Path)
    parser.add_argument('--apksigner', type=Path)
    parser.add_argument('--zipalign', type=Path)
    args = parser.parse_args()
    try:
        verify(args.apk, args.apksigner, args.zipalign)
    except (ValueError, subprocess.CalledProcessError) as error:
        details = str(error)
        if isinstance(error, subprocess.CalledProcessError):
            for output in (error.stdout, error.stderr):
                if output:
                    details += " " + (output.decode(errors="replace") if isinstance(output, bytes) else output)
        # Preserve real tool diagnostics in GitHub annotations as well as local logs.
        print("::error::" + details.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A"))
        raise SystemExit(1)
