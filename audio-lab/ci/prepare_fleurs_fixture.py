#!/usr/bin/env python3
"""Prepare one pinned FLEURS fixture for the shared host-only STT harness.

Supply the exact WAV linked in FLEURS_SINGLE_HOST_FA.md; no network is used.
The fixed reference is the upstream raw_transcription, not an ASR prediction.
This intentionally does not claim to create a representative multi-speaker set.
"""
import argparse
import hashlib
import json
import math
import pathlib
import struct
import wave

SOURCE_SHA256 = "1d61a7c35bd23de657aac5d557036e170ff8733ecae4616271e52f8514b4c61f"
REFERENCE = "بزرگترین مسابقه سال در ماه دسامبر در زمین‌های چوگان «لاس کانیتاس» اتفاق می‌افتد."
SAMPLE_ID = "fleurs-fa-ir-validation-10049006222377318397"


def convert(source, output):
    data = source.read_bytes()
    if hashlib.sha256(data).hexdigest() != SOURCE_SHA256:
        raise ValueError("Unexpected source SHA-256")
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE" or struct.unpack_from("<I", data, 4)[0] + 8 != len(data):
        raise ValueError("Invalid RIFF WAV")
    offset, fmt, samples = 12, None, None
    while offset + 8 <= len(data):
        kind, size = struct.unpack_from("<4sI", data, offset)
        start, end = offset + 8, offset + 8 + size
        if end > len(data):
            raise ValueError("Truncated WAV chunk")
        if kind == b"fmt ":
            if fmt is not None or size < 16:
                raise ValueError("Invalid WAV format chunk")
            fmt = struct.unpack_from("<HHIIHH", data, start)
        elif kind == b"data":
            if samples is not None:
                raise ValueError("Duplicate data chunk")
            samples = data[start:end]
        offset = end + (size % 2)
    if offset != len(data) or fmt != (3, 1, 16000, 64000, 4, 32) or samples is None or len(samples) != 152640 * 4:
        raise ValueError("Expected the pinned mono 16kHz float32 source")
    pcm = bytearray()
    for (value,) in struct.iter_unpack("<f", samples):
        if not math.isfinite(value):
            raise ValueError("Non-finite sample")
        # Round to nearest integer (ties to even), then saturate to signed PCM16.
        pcm.extend(struct.pack("<h", max(-32768, min(32767, round(value * 32768)))))
    output.mkdir(parents=True, exist_ok=True)
    wav_path = output / "fleurs-fa-ir-validation-10049006222377318397-pcm16.wav"
    with wave.open(str(wav_path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(pcm)
    manifest = [{"id": SAMPLE_ID, "wav": wav_path.name, "reference": REFERENCE}]
    manifest_path = output / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return hashlib.sha256(wav_path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=pathlib.Path)
    parser.add_argument("output_directory", type=pathlib.Path)
    args = parser.parse_args()
    print("pcm16_wav_sha256=" + convert(args.source, args.output_directory))


if __name__ == "__main__":
    main()
