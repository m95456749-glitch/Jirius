#!/usr/bin/env python3
"""Unit tests for the APK verifier; fixtures are synthetic ZIPs, not real APKs."""
from __future__ import annotations

import gzip
import io
import json
import tarfile
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

from verify_arvo_android_apk import (
    CREDENTIAL_SCAN_CHUNK_SIZE,
    ApkVerificationError,
    REQUIRED_ASSETS,
    verify_apk_zip,
    verify_tauri_config,
)


def arm64_elf(machine: int = 183) -> bytes:
    """Small synthetic ELF64 AArch64 shared-object header for unit fixtures."""
    header = bytearray(64)
    header[:4] = b"\x7fELF"
    header[4] = 2  # ELFCLASS64
    header[5] = 1  # little endian
    header[6] = 1  # ELF identification version
    header[16:18] = (3).to_bytes(2, "little")  # ET_DYN
    header[18:20] = machine.to_bytes(2, "little")
    header[20:24] = (1).to_bytes(4, "little")
    header[52:54] = (64).to_bytes(2, "little")
    return bytes(header)


def vosk_model_tar_gz() -> bytes:
    tar_buffer = io.BytesIO()
    payload = b"synthetic model"
    with tarfile.open(fileobj=tar_buffer, mode="w") as archive:
        info = tarfile.TarInfo("model/am/final.mdl")
        info.size = len(payload)
        archive.addfile(info, io.BytesIO(payload))
    gzip_buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=gzip_buffer, mode="wb", mtime=0) as archive:
        archive.write(tar_buffer.getvalue())
    return gzip_buffer.getvalue()


BASE_ENTRIES = {
    "AndroidManifest.xml": b"binary manifest fixture",
    "lib/arm64-v8a/libjirius_studio_gui_lib.so": arm64_elf(),
    "lib/arm64-v8a/libonnxruntime4j_jni.so": arm64_elf(),
    "assets/hey_jarvis.onnx": b"wake fixture",
    "assets/melspectrogram.onnx": b"spectrogram fixture",
    "assets/embedding_model.onnx": b"embedding fixture",
    "assets/gesture_recognizer.task": b"gesture fixture",
    "assets/web/index.html": b"<script src='app.js'></script>",
    "assets/web/app.js": (
        b"https://api.groq.com/openai/v1/audio/transcriptions "
        b"https://api.groq.com/openai/v1/chat/completions "
        b"https://${region}-speech.googleapis.com/v2/projects/ "
        b"https://generativelanguage.googleapis.com/v1beta"
    ),
    "classes.dex": b"Landroid/speech/tts/TextToSpeech;",
}


def open_fixture(entries: dict[str, bytes]) -> zipfile.ZipFile:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as apk:
        for name, data in entries.items():
            apk.writestr(name, data)
    buffer.seek(0)
    return zipfile.ZipFile(buffer, "r")


def write_source_assets(directory: Path) -> None:
    for apk_path in REQUIRED_ASSETS:
        (directory / Path(apk_path).name).write_bytes(BASE_ENTRIES[apk_path])


class VerifyArvoApkTests(unittest.TestCase):
    def test_accepts_arm64_online_system_tts_archive_with_required_models_and_routes(self) -> None:
        with open_fixture(BASE_ENTRIES) as apk:
            verify_apk_zip(apk)

    def test_rejects_missing_arm64_native_library(self) -> None:
        entries = {k: v for k, v in BASE_ENTRIES.items() if not k.startswith("lib/")}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "no ARM64"):
            verify_apk_zip(apk)

    def test_rejects_non_arm64_elf_hidden_under_arm64_path(self) -> None:
        entries = {**BASE_ENTRIES, "lib/arm64-v8a/libjirius_studio_gui_lib.so": arm64_elf(machine=62)}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "expected AArch64"):
            verify_apk_zip(apk)

    def test_rejects_non_elf_bytes_with_so_filename(self) -> None:
        entries = {**BASE_ENTRIES, "lib/arm64-v8a/libjirius_studio_gui_lib.so": b"not an ELF binary"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "missing ELF magic"):
            verify_apk_zip(apk)

    def test_rejects_extra_abi(self) -> None:
        entries = {**BASE_ENTRIES, "lib/x86_64/libother.so": b"wrong ABI"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "x86_64"):
            verify_apk_zip(apk)

    def test_rejects_missing_wake_word_asset(self) -> None:
        entries = {k: v for k, v in BASE_ENTRIES.items() if k != "assets/hey_jarvis.onnx"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "hey_jarvis.onnx"):
            verify_apk_zip(apk)

    def test_rejects_empty_onnx_model_content(self) -> None:
        entries = {**BASE_ENTRIES, "assets/hey_jarvis.onnx": b""}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "asset is empty"):
            verify_apk_zip(apk)

    def test_compares_packaged_model_bytes_with_repository_sources(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source_dir = Path(directory)
            write_source_assets(source_dir)
            with open_fixture(BASE_ENTRIES) as apk:
                verify_apk_zip(apk, source_dir)

            altered = {**BASE_ENTRIES, "assets/hey_jarvis.onnx": b"different model at the same path"}
            with open_fixture(altered) as apk, self.assertRaisesRegex(ApkVerificationError, "do not match repository source"):
                verify_apk_zip(apk, source_dir)

    def test_rejects_missing_onnx_runtime(self) -> None:
        entries = {k: v for k, v in BASE_ENTRIES.items() if "onnxruntime" not in k}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "ONNX Runtime"):
            verify_apk_zip(apk)

    def test_rejects_vosk_model_archive(self) -> None:
        entries = {**BASE_ENTRIES, "assets/vosk/fa-model.tar.gz": b"offline model fixture"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Vosk model path"):
            verify_apk_zip(apk)

    def test_rejects_vosk_tar_content_under_an_unrelated_filename(self) -> None:
        entries = {**BASE_ENTRIES, "assets/payload.bin": vosk_model_tar_gz()}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Vosk model tar content"):
            verify_apk_zip(apk)

    def test_rejects_vosk_dex_classes(self) -> None:
        entries = {**BASE_ENTRIES, "classes.dex": b"Lorg/vosk/Model;"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Vosk classes"):
            verify_apk_zip(apk)

    def test_rejects_sherpa_voice_assets(self) -> None:
        entries = {**BASE_ENTRIES, "assets/tts-fa/model.onnx": b"embedded voice fixture"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Sherpa/embedded-TTS"):
            verify_apk_zip(apk)

    def test_rejects_sherpa_native_library(self) -> None:
        entries = {**BASE_ENTRIES, "lib/arm64-v8a/libsherpa-onnx-jni.so": arm64_elf() + b"sherpa fixture"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Sherpa/embedded-TTS"):
            verify_apk_zip(apk)

    def test_allows_frontend_markers_embedded_in_the_main_native_library(self) -> None:
        entries = {
            path: contents
            for path, contents in BASE_ENTRIES.items()
            if not path.startswith("assets/web/")
        }
        entries["lib/arm64-v8a/libjirius_studio_gui_lib.so"] = (
            arm64_elf() + b"frontend references to sherpa and vosk are not native payloads"
        )
        with tempfile.TemporaryDirectory() as directory:
            dist = Path(directory) / "dist"
            (dist / "assets").mkdir(parents=True)
            (dist / "index.html").write_bytes(BASE_ENTRIES["assets/web/index.html"])
            (dist / "assets" / "index-test.js").write_bytes(BASE_ENTRIES["assets/web/app.js"])
            with open_fixture(entries) as apk:
                verify_apk_zip(apk, web_assets=dist)

    def test_rejects_missing_provider_route_in_tauri_frontend_dist(self) -> None:
        entries = {
            path: contents
            for path, contents in BASE_ENTRIES.items()
            if not path.startswith("assets/web/")
        }
        with tempfile.TemporaryDirectory() as directory:
            dist = Path(directory) / "dist"
            dist.mkdir()
            (dist / "index.html").write_bytes(b"<html></html>")
            (dist / "app.js").write_bytes(b"Gemini only")
            with open_fixture(entries) as apk, self.assertRaisesRegex(
                ApkVerificationError, "required online provider route missing"
            ):
                verify_apk_zip(apk, web_assets=dist)

    def test_rejects_sherpa_classes_in_dex(self) -> None:
        entries = {**BASE_ENTRIES, "classes.dex": b"Lcom/k2fsa/sherpa/onnx/OfflineTts;"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Sherpa ONNX classes"):
            verify_apk_zip(apk)

    def test_rejects_missing_android_system_tts_reference(self) -> None:
        entries = {**BASE_ENTRIES, "classes.dex": b"Lcom/jarvis/phone/PhonePlugin;"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "System TextToSpeech"):
            verify_apk_zip(apk)

    def test_rejects_missing_groq_route(self) -> None:
        entries = {**BASE_ENTRIES, "assets/web/app.js": b"-speech.googleapis.com/v2/projects/ generativelanguage.googleapis.com/v1beta"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Groq Whisper STT"):
            verify_apk_zip(apk)

    def test_rejects_missing_google_speech_route(self) -> None:
        entries = {**BASE_ENTRIES, "assets/web/app.js": b"api.groq.com/openai/v1/audio/transcriptions api.groq.com/openai/v1/chat/completions generativelanguage.googleapis.com/v1beta"}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "Google Cloud Speech"):
            verify_apk_zip(apk)

    def test_rejects_an_inlined_provider_key_without_printing_it(self) -> None:
        secret = b"gsk_" + b"A" * 40
        entries = {**BASE_ENTRIES, "assets/web/app.js": BASE_ENTRIES["assets/web/app.js"] + b";" + secret}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "possible embedded API credential") as caught:
            verify_apk_zip(apk)
        self.assertNotIn(secret.decode("ascii"), str(caught.exception))

    def test_rejects_a_credential_in_binary_resource_content(self) -> None:
        entries = {**BASE_ENTRIES, "resources.arsc": b"\x00" + b"AIzaSy" + b"A" * 35}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "possible embedded API credential"):
            verify_apk_zip(apk)

    def test_rejects_a_credential_in_an_unrecognized_binary_extension(self) -> None:
        secret = b"sk-proj-" + b"Q" * 40
        entries = {**BASE_ENTRIES, "assets/opaque.payload": b"\x00" + secret}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "possible embedded API credential"):
            verify_apk_zip(apk)

    def test_rejects_a_credential_split_across_scan_chunks(self) -> None:
        secret = b"gsk_" + b"Z" * 40
        content = b"\x00" * (CREDENTIAL_SCAN_CHUNK_SIZE - 2) + secret
        entries = {**BASE_ENTRIES, "assets/opaque.payload": content}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "possible embedded API credential"):
            verify_apk_zip(apk)

    def test_scans_every_duplicate_filename_zip_entry(self) -> None:
        secret = b"AIzaSy" + b"B" * 35
        buffer = io.BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for name, data in BASE_ENTRIES.items():
                    archive.writestr(name, data)
                archive.writestr("assets/duplicate.bin", b"safe first entry")
                archive.writestr("assets/duplicate.bin", b"\x00" + secret)
        buffer.seek(0)
        with zipfile.ZipFile(buffer, "r") as apk, self.assertRaisesRegex(ApkVerificationError, "possible embedded API credential"):
            verify_apk_zip(apk)

    def test_allows_vertex_parser_pem_marker_constants_without_key_material(self) -> None:
        parser_markers = b'const h="-----BEGIN PRIVATE KEY-----"; const f="-----END PRIVATE KEY-----";'
        entries = {**BASE_ENTRIES, "assets/web/app.js": BASE_ENTRIES["assets/web/app.js"] + parser_markers}
        with open_fixture(entries) as apk:
            verify_apk_zip(apk)

    def test_rejects_a_full_embedded_private_key(self) -> None:
        pem = (
            b"-----BEGIN PRIVATE KEY-----\\n"
            + b"A" * 48
            + b"\\n"
            + b"B" * 48
            + b"\\n-----END PRIVATE KEY-----"
        )
        entries = {**BASE_ENTRIES, "assets/web/app.js": BASE_ENTRIES["assets/web/app.js"] + b";" + pem}
        with open_fixture(entries) as apk, self.assertRaisesRegex(ApkVerificationError, "possible embedded API credential"):
            verify_apk_zip(apk)

    def test_rejects_tauri_connect_src_missing_provider_domain(self) -> None:
        config = {"app": {"security": {"csp": "default-src 'self'; connect-src 'self' https://api.groq.com"}}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tauri.conf.json"
            path.write_text(json.dumps(config), encoding="utf-8")
            with self.assertRaisesRegex(ApkVerificationError, "speech.googleapis.com"):
                verify_tauri_config(path)

    def test_accepts_tauri_connect_src_for_groq_google_speech_and_gemini(self) -> None:
        config = {
            "app": {
                "security": {
                    "csp": (
                        "default-src 'self'; connect-src 'self' https://api.groq.com "
                        "https://*.speech.googleapis.com https://generativelanguage.googleapis.com"
                    )
                }
            }
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tauri.conf.json"
            path.write_text(json.dumps(config), encoding="utf-8")
            verify_tauri_config(path)


if __name__ == "__main__":
    unittest.main(verbosity=2)

class PersianWakeVerificationTests(unittest.TestCase):
    def test_opt_in_does_not_allow_missing_runtime_or_unverified_assets(self):
        with open_fixture(BASE_ENTRIES) as apk:
            with self.assertRaisesRegex(ApkVerificationError, 'Persian wake'):
                verify_apk_zip(apk, persian_wake=True)

    def test_opt_in_verifies_native_wake_model_against_source(self):
        entries = dict(BASE_ENTRIES)
        entries['lib/arm64-v8a/libvosk.so'] = arm64_elf()
        entries['classes2.dex'] = b'Lorg/vosk/Recognizer;'
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)
            for path in REQUIRED_ASSETS:
                (source / Path(path).name).write_bytes(entries[path])
            for relative in ['am/final.mdl', 'conf/model.conf', 'conf/mfcc.conf', 'graph/HCLr.fst', 'graph/Gr.fst', 'ivector/final.ie', 'source-sha256']:
                file = source / 'wake-fa' / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(b'synthetic verified model')
                entries['assets/wake-fa/' + relative] = file.read_bytes()
            with open_fixture(entries) as apk:
                verify_apk_zip(apk, source_assets=source, persian_wake=True)
            entries['assets/wake-fa/am/final.mdl'] = b'tampered'
            with open_fixture(entries) as apk:
                with self.assertRaisesRegex(ApkVerificationError, 'differs from verified source'):
                    verify_apk_zip(apk, source_assets=source, persian_wake=True)
