#!/usr/bin/env python3
"""Check the intentionally public NEX community-build identity; optionally verify an APK."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SIGNING = ROOT / 'jarvis-studio-gui/src-tauri/gen/android/signing'


def verify(apk=None, apksigner=None):
    expected = (SIGNING / 'certificate.sha256').read_text().strip().lower()
    if not re.fullmatch(r'[a-f0-9]{64}', expected):
        raise ValueError('Invalid pinned signing certificate digest')
    keytool = shutil.which('keytool')
    if not keytool and os.environ.get('JAVA_HOME'):
        keytool = str(Path(os.environ['JAVA_HOME']) / 'bin/keytool')
    if not keytool:
        raise ValueError('keytool is required to verify the persistent signing identity')
    # Passwords are deliberately public, not repository secrets.
    certificate = subprocess.run([
        keytool, '-exportcert', '-keystore', str(SIGNING / 'nex-stable-debug.keystore'),
        '-storetype', 'JKS', '-storepass', 'android', '-alias', 'androiddebugkey',
    ], check=True, capture_output=True).stdout
    if hashlib.sha256(certificate).hexdigest() != expected:
        raise ValueError('Versioned keystore does not match the pinned NEX certificate')
    if apk:
        tool = str(apksigner) if apksigner else shutil.which('apksigner')
        if not tool:
            raise ValueError('Supply --apksigner or put Android apksigner on PATH')
        legacy = subprocess.run([tool, 'verify', '--verbose', '--print-certs', '--min-sdk-version', '23', str(apk)],
                                check=True, capture_output=True, text=True)
        digests = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([a-fA-F0-9:]+)\s*$',
                             legacy.stdout, re.MULTILINE)
        if len(digests) != 1 or digests[0].replace(':', '').lower() != expected:
            raise ValueError(f'APK is not signed exclusively with the pinned NEX certificate: expected={expected}, found={digests}, output={legacy.stdout}')
        # API 23 exercises v1 compatibility; API 24 is the APK's actual minimum and
        # confirms v2/v3 verification on the supported platform range.
        modern = subprocess.run([tool, 'verify', '--verbose', '--print-certs', '--min-sdk-version', '24', str(apk)],
                                check=True, capture_output=True, text=True)
        for scheme, output in (('v1', legacy.stdout), ('v2', legacy.stdout), ('v2', modern.stdout), ('v3', modern.stdout)):
            if not re.search(r'^Verified using ' + scheme + r' scheme[^\r\n]*:\s*true\s*$', output, re.MULTILINE):
                raise ValueError('APK signature scheme ' + scheme + ' is missing or not verified')
    print('PASS: persistent NEX certificate SHA-256 ' + expected)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', type=Path)
    parser.add_argument('--apksigner', type=Path)
    args = parser.parse_args()
    try:
        verify(args.apk, args.apksigner)
    except (ValueError, subprocess.CalledProcessError) as error:
        details = str(error)
        if isinstance(error, subprocess.CalledProcessError):
            for output in (error.stdout, error.stderr):
                if output:
                    details += " " + (output.decode(errors="replace") if isinstance(output, bytes) else output)
        # Preserve real tool diagnostics in GitHub annotations as well as local logs.
        print("::error::" + details.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A"))
        raise SystemExit(1)
