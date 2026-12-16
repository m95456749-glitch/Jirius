#!/usr/bin/env python3
"""Verify ARVO's Android APK packaging contract without building or installing it.

This archive-level check is intentionally independent of apkanalyzer/apksigner,
which the workflow uses for the binary manifest, package ID and debug signature.
It does not make runtime claims about a device or any online service.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import re
import sys
import tarfile
import zipfile
import zlib
from pathlib import Path, PurePosixPath


class ApkVerificationError(ValueError):
    """Raised when an APK/configuration does not meet ARVO's packaging contract."""


REQUIRED_ASSETS = (
    "assets/hey_jarvis.onnx",
    "assets/melspectrogram.onnx",
    "assets/embedding_model.onnx",
    "assets/gesture_recognizer.task",
)
NATIVE_SO = re.compile(r"^lib/([^/]+)/[^/]+\.so$", re.IGNORECASE)
DEX_FILE = re.compile(r"^classes(?:\d+)?\.dex$", re.IGNORECASE)
WEB_ASSET_SUFFIXES = {".html", ".js", ".mjs"}
CREDENTIAL_SCAN_CHUNK_SIZE = 1024 * 1024
CREDENTIAL_SCAN_OVERLAP = 512
REQUIRED_WEB_MARKERS = {
    "Groq Whisper STT": b"https://api.groq.com/openai/v1/audio/transcriptions",
    "Groq chat API": b"https://api.groq.com/openai/v1/chat/completions",
    "Google Cloud Speech v2": b"-speech.googleapis.com/v2/projects/",
    "Google Gemini API": b"https://generativelanguage.googleapis.com/v1beta",
}
SHERPA_DEX_MARKERS = (
    b"com/k2fsa/sherpa/onnx/",
    b"com.k2fsa.sherpa.onnx.",
)
VOSK_DEX_MARKERS = (
    b"org/vosk/",
    b"com/alphacephei/vosk/",
    b"com.alphacephei.vosk.",
)
VOSK_MODEL_MEMBER_SUFFIXES = (
    "am/final.mdl",
    "conf/mfcc.conf",
    "graph/hclg.fst",
    "graph/gr.fst",
    "ivector/final.ie",
)
VOSK_TAR_MEMBER_LIMIT = 512


def _arm64_elf_issue(data: bytes) -> str | None:
    """Return a diagnostic unless data starts with an ELF64 AArch64 .so header."""
    if data[:4] != b"\x7fELF":
        return "missing ELF magic"
    if len(data) < 64:
        return "truncated ELF64 header"
    if data[4] != 2:
        return f"ELF class is {data[4]}, expected ELF64"
    if data[5] != 1:
        return f"ELF byte order is {data[5]}, expected little-endian"
    if data[6] != 1:
        return f"ELF identification version is {data[6]}, expected 1"
    elf_type = int.from_bytes(data[16:18], "little")
    machine = int.from_bytes(data[18:20], "little")
    version = int.from_bytes(data[20:24], "little")
    header_size = int.from_bytes(data[52:54], "little")
    if elf_type != 3:
        return f"ELF type is {elf_type}, expected shared object (ET_DYN=3)"
    if machine != 183:
        return f"ELF machine is {machine}, expected AArch64 (183)"
    if version != 1:
        return f"ELF version is {version}, expected 1"
    if header_size < 64:
        return f"ELF header size is {header_size}, expected at least 64"
    return None


def _zip_member_is_vosk_tar(apk: zipfile.ZipFile, path: str) -> bool:
    """Inspect gzip/tar content for Vosk model structure, independent of filenames."""
    try:
        with apk.open(path, "r") as compressed:
            if compressed.read(2) != b"\x1f\x8b":
                return False
        with apk.open(path, "r") as compressed:
            with gzip.GzipFile(fileobj=compressed, mode="rb") as unpacked:
                with tarfile.open(fileobj=unpacked, mode="r|") as archive:
                    for index, member in enumerate(archive):
                        if index >= VOSK_TAR_MEMBER_LIMIT:
                            break
                        normalized = member.name.casefold().lstrip("./")
                        if any(
                            normalized == suffix or normalized.endswith("/" + suffix)
                            for suffix in VOSK_MODEL_MEMBER_SUFFIXES
                        ):
                            return True
    except (OSError, EOFError, gzip.BadGzipFile, tarfile.TarError, RuntimeError, ValueError, NotImplementedError, zlib.error):
        # Ordinary gzip assets need not be tar files; the path and DEX checks are
        # independent. Do not treat arbitrary malformed compressed data as Vosk.
        return False
    return False


# Catch common provider credential formats if they ever get inlined into packaged
# text/DEX. The verifier reports only the member path, never the matched secret.
PEM_NEWLINE = rb"(?:\\r\\n|\\n|\\r|\r\n|\n|\r)"
EMBEDDED_SECRET_PATTERNS = (
    re.compile(rb"\bgsk_[A-Za-z0-9_-]{32,}\b"),
    re.compile(rb"\bAIza[A-Za-z0-9_-]{30,}\b"),
    re.compile(rb"\bsk-(?:proj-)?[A-Za-z0-9_-]{28,}\b"),
    # Source code may legitimately contain BEGIN/END marker constants (Vertex
    # service-account parser). Require actual key material after the header.
    re.compile(
        rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
        + PEM_NEWLINE
        + rb"(?:[A-Za-z0-9+/=]{80,}|[A-Za-z0-9+/=]{40,}"
        + PEM_NEWLINE
        + rb"[A-Za-z0-9+/=]{40,})"
    ),
)
REQUIRED_CONNECT_HOSTS = (
    "https://api.groq.com",
    "https://*.speech.googleapis.com",
    "https://generativelanguage.googleapis.com",
)


def _is_vosk_payload(path: str) -> bool:
    normalized = PurePosixPath(path.casefold()).as_posix().lstrip("./")
    parts = PurePosixPath(normalized).parts
    return (
        any("vosk" in part for part in parts)
        or any(part.startswith("vosk-model") for part in parts)
        or (bool(parts) and parts[-1] == "fa-model.tar.gz")
        or any(
            normalized == suffix or normalized.endswith("/" + suffix)
            for suffix in VOSK_MODEL_MEMBER_SUFFIXES
        )
    )


def _is_sherpa_or_embedded_voice_path(path: str) -> bool:
    parts = PurePosixPath(path.casefold()).parts
    return any("sherpa" in part or "tts-fa" in part for part in parts)


def _read_member(apk: zipfile.ZipFile, path: str) -> bytes:
    try:
        return apk.read(path)
    except (OSError, zipfile.BadZipFile, RuntimeError, KeyError, NotImplementedError) as exc:
        raise ApkVerificationError(f"could not read APK member {path!r}: {exc}") from exc


def _member_contains_embedded_secret(apk: zipfile.ZipFile, member_info: zipfile.ZipInfo) -> bool:
    """Search one raw ZIP entry, preserving chunk overlap and duplicate filenames."""
    overlap = b""
    try:
        # Passing ZipInfo instead of its filename makes duplicate-name entries
        # independently inspectable; ZipFile.open(name) resolves only one copy.
        with apk.open(member_info, "r") as member:
            while chunk := member.read(CREDENTIAL_SCAN_CHUNK_SIZE):
                window = overlap + chunk
                if any(pattern.search(window) for pattern in EMBEDDED_SECRET_PATTERNS):
                    return True
                overlap = window[-CREDENTIAL_SCAN_OVERLAP:]
    except (OSError, zipfile.BadZipFile, RuntimeError, KeyError, NotImplementedError, zlib.error) as exc:
        raise ApkVerificationError(f"could not scan APK member {member_info.filename!r}: {exc}") from exc
    return False


def verify_apk_zip(
    apk: zipfile.ZipFile,
    source_assets: Path | None = None,
    web_assets: Path | None = None,
    persian_wake: bool = False,
) -> None:
    """Raise unless an open ZIP meets the content contract; optionally byte-compare models."""
    try:
        corrupt_member = apk.testzip()
    except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
        raise ApkVerificationError(f"APK ZIP is unreadable: {exc}") from exc
    if corrupt_member is not None:
        raise ApkVerificationError(f"APK ZIP CRC check failed at {corrupt_member!r}")

    names = {info.filename for info in apk.infolist() if not info.is_dir()}
    errors: list[str] = []

    if "AndroidManifest.xml" not in names:
        errors.append("AndroidManifest.xml is missing")

    missing_assets = [path for path in REQUIRED_ASSETS if path not in names]
    if missing_assets:
        errors.append("required offline wake/gesture assets missing: " + ", ".join(missing_assets))
    for apk_path in REQUIRED_ASSETS:
        if apk_path not in names:
            continue
        contents = _read_member(apk, apk_path)
        if not contents:
            errors.append(f"required offline model/gesture asset is empty: {apk_path}")
        if source_assets is not None:
            source_path = source_assets / PurePosixPath(apk_path).name
            try:
                source_contents = source_path.read_bytes()
            except OSError as exc:
                errors.append(f"source asset is unavailable for APK comparison ({source_path}): {exc}")
            else:
                if not source_contents:
                    errors.append(f"source model/gesture asset is empty: {source_path}")
                elif hashlib.sha256(contents).digest() != hashlib.sha256(source_contents).digest():
                    errors.append(f"APK asset bytes do not match repository source: {apk_path}")

    native_members = [
        (path, match.group(1))
        for path in names
        if (match := NATIVE_SO.fullmatch(path))
    ]
    if not any(abi == "arm64-v8a" for _, abi in native_members):
        errors.append("no ARM64 native library found under lib/arm64-v8a/")
    other_abis = sorted({abi for _, abi in native_members if abi != "arm64-v8a"})
    if other_abis:
        errors.append("unexpected non-ARM64 native libraries found for: " + ", ".join(other_abis))

    arm64_libraries = {
        path: _read_member(apk, path)
        for path, abi in native_members
        if abi == "arm64-v8a"
    }
    for path, body in arm64_libraries.items():
        issue = _arm64_elf_issue(body)
        if issue:
            errors.append(f"ARM64 library content is invalid at {path!r}: {issue}")
    has_onnx_runtime = any(
        abi == "arm64-v8a" and "onnxruntime" in PurePosixPath(path).name.casefold()
        for path, abi in native_members
    )
    if not has_onnx_runtime:
        errors.append("ONNX Runtime native library missing from lib/arm64-v8a/")

    vosk_payloads = sorted(path for path in names if _is_vosk_payload(path))
    if vosk_payloads and not persian_wake:
        errors.append("Vosk model path unexpectedly packaged: " + ", ".join(vosk_payloads))
    vosk_tar_contents = sorted(
        path for path in names if _zip_member_is_vosk_tar(apk, path)
    )
    if vosk_tar_contents:
        errors.append("Vosk model tar content unexpectedly packaged: " + ", ".join(vosk_tar_contents))

    sherpa_paths = sorted(path for path in names if _is_sherpa_or_embedded_voice_path(path))
    if sherpa_paths:
        errors.append("Sherpa/embedded-TTS payload unexpectedly packaged: " + ", ".join(sherpa_paths))

    dex_paths = sorted(path for path in names if DEX_FILE.fullmatch(PurePosixPath(path).name))
    if not dex_paths:
        errors.append("no DEX bytecode found to verify Android System TTS / optional engines")
    found_system_tts = False
    sherpa_dex: list[str] = []
    vosk_dex: list[str] = []
    for path in dex_paths:
        body = _read_member(apk, path).lower()
        if b"android/speech/tts/texttospeech" in body:
            found_system_tts = True
        if any(marker.lower() in body for marker in SHERPA_DEX_MARKERS):
            sherpa_dex.append(path)
        if any(marker.lower() in body for marker in VOSK_DEX_MARKERS):
            vosk_dex.append(path)
    if dex_paths and not found_system_tts:
        errors.append("Android System TextToSpeech reference missing from DEX")
    if sherpa_dex:
        errors.append("Sherpa ONNX classes unexpectedly found in: " + ", ".join(sherpa_dex))
    if vosk_dex and not persian_wake:
        errors.append("Vosk classes unexpectedly found in: " + ", ".join(vosk_dex))

    if persian_wake:
        required_fa = ["am/final.mdl", "conf/model.conf", "conf/mfcc.conf", "graph/HCLr.fst", "graph/Gr.fst", "ivector/final.ie", "source-sha256"]
        for relative in required_fa:
            path = "assets/wake-fa/" + relative
            if path not in names or not _read_member(apk, path):
                errors.append("Persian wake model asset missing or empty: " + path)
        if "lib/arm64-v8a/libvosk.so" not in names or not vosk_dex:
            errors.append("Persian wake requires ARM64 Vosk runtime and DEX classes")
        unexpected = [path for path in vosk_payloads if not path.startswith("assets/wake-fa/") and path != "lib/arm64-v8a/libvosk.so"]
        if unexpected:
            errors.append("Unexpected Vosk payload outside Persian wake model: " + ", ".join(unexpected))
        if source_assets is None or not (source_assets / "wake-fa/source-sha256").is_file():
            errors.append("Persian wake verification requires prepared --source-assets")
        else:
            for source in (source_assets / "wake-fa").rglob("*"):
                if not source.is_file():
                    continue
                path = "assets/" + source.relative_to(source_assets).as_posix()
                if path not in names or hashlib.sha256(_read_member(apk, path)).digest() != hashlib.sha256(source.read_bytes()).digest():
                    errors.append("Persian wake asset differs from verified source: " + path)

    web_paths = sorted(
        path for path in names
        if PurePosixPath(path).suffix.casefold() in WEB_ASSET_SUFFIXES
    )
    if web_paths:
        # Some Tauri Android builds keep frontend files as ordinary APK members.
        web_bodies = {path: _read_member(apk, path) for path in web_paths}
    elif web_assets is not None:
        # Other Tauri Android builds compile the frontend into the Rust library,
        # so the APK ZIP has no standalone .html/.js members. Verify the exact
        # frontendDist consumed by `tauri android build` instead of treating that
        # packaging layout as a missing-asset failure.
        if not web_assets.is_dir():
            errors.append(f"Tauri frontend distribution is missing: {web_assets}")
            web_bodies = {}
        else:
            dist_paths = sorted(
                path for path in web_assets.rglob("*")
                if path.is_file() and path.suffix.casefold() in WEB_ASSET_SUFFIXES
            )
            if not dist_paths:
                errors.append(f"no HTML/JavaScript assets found in Tauri frontend distribution: {web_assets}")
            web_bodies = {}
            for path in dist_paths:
                try:
                    web_bodies[path.as_posix()] = path.read_bytes()
                except OSError as exc:
                    errors.append(f"could not read Tauri frontend asset {path}: {exc}")
    else:
        errors.append("no standalone APK HTML/JavaScript assets; pass --web-assets for Tauri's frontendDist")
        web_bodies = {}

    for label, marker in REQUIRED_WEB_MARKERS.items():
        if not any(marker.lower() in body.lower() for body in web_bodies.values()):
            errors.append(f"required online provider route missing from verified frontend assets: {label}")

    for member_info in apk.infolist():
        if not member_info.is_dir() and _member_contains_embedded_secret(apk, member_info):
            errors.append(
                f"possible embedded API credential/private key found in {member_info.filename!r}"
            )

    if errors:
        raise ApkVerificationError("APK content verification failed:\n - " + "\n - ".join(errors))


def verify_tauri_config(path: Path) -> None:
    """Require provider connect-src hosts in the source Tauri security configuration."""
    try:
        with path.open("r", encoding="utf-8") as handle:
            config = json.load(handle)
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ApkVerificationError(f"cannot read Tauri config {path}: {exc}") from exc

    app_config = config.get("app") if isinstance(config, dict) else None
    security = app_config.get("security") if isinstance(app_config, dict) else None
    csp = security.get("csp") if isinstance(security, dict) else None
    if not isinstance(csp, str):
        raise ApkVerificationError(f"Tauri config {path} has no string app.security.csp")
    connect_src = next(
        (directive.strip().split()[1:] for directive in csp.split(";")
         if directive.strip().lower().startswith("connect-src ")),
        [],
    )
    missing = [host for host in REQUIRED_CONNECT_HOSTS if host not in connect_src]
    if missing:
        raise ApkVerificationError(
            "Tauri connect-src is missing required provider hosts: " + ", ".join(missing)
        )


def verify_apk_file(
    path: Path,
    source_assets: Path | None = None,
    web_assets: Path | None = None,
    persian_wake: bool = False,
) -> None:
    if not path.is_file():
        raise ApkVerificationError(f"APK file does not exist: {path}")
    try:
        with zipfile.ZipFile(path, "r") as apk:
            verify_apk_zip(apk, source_assets, web_assets, persian_wake)
    except zipfile.BadZipFile as exc:
        raise ApkVerificationError(f"not a valid APK ZIP: {exc}") from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path, nargs="?", help="APK file to inspect")
    parser.add_argument(
        "--source-assets", type=Path,
        help="compare packaged wake/gesture assets byte-for-byte with this source assets directory",
    )
    parser.add_argument(
        "--web-assets", type=Path,
        help="verify provider routes in this Tauri frontendDist when the APK embeds it in native code",
    )
    parser.add_argument(
        "--tauri-config", type=Path,
        help="verify the source Tauri connect-src host allowlist (can be used without an APK)",
    )
    parser.add_argument("--persian-wake", action="store_true", help="require the new native Persian wake model and compare it with prepared source assets")
    args = parser.parse_args(argv)
    if args.apk is None and args.tauri_config is None:
        parser.error("provide an APK, --tauri-config, or both")

    try:
        if args.apk is not None:
            verify_apk_file(args.apk, args.source_assets, args.web_assets, args.persian_wake)
        if args.tauri_config is not None:
            verify_tauri_config(args.tauri_config)
    except (ApkVerificationError, OSError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1

    if args.apk is not None:
        print(
            "PASS: APK content has ARM64 ELF libraries, ONNX Runtime and required "
            "wake/gesture assets; Android System TTS and required Groq/Google routes "
            "were verified; no Sherpa payload or recognized embedded credential was found. "
            + ("Native Persian wake model/runtime verified." if args.persian_wake else "No Vosk payload was found.")
        )
        if args.source_assets is not None:
            print("PASS: packaged wake/gesture asset bytes match the repository source files.")
        if args.web_assets is not None:
            print("NOTE: if Tauri embeds frontend files in the Android native library, route markers were verified against the supplied frontendDist.")
        print("NOTE: package ID, debuggable flag and APK signature must still be checked with Android SDK tools.")
    if args.tauri_config is not None:
        print("PASS: Tauri connect-src includes Groq, Google Speech and Gemini API hosts.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
