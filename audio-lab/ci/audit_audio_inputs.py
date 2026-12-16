#!/usr/bin/env python3
"""Audit six *ManaTTS* pilot input conversions locally; this is not ASR inference.

Accepts a pre-downloaded official sample archive and ffmpeg executable. Checks the
pinned archive SHA before reading; never fetches assets or changes the repository.
"""
import argparse
import array
import hashlib
import json
import math
import pathlib
import subprocess
import sys
import tempfile
import wave
import zipfile

ARCHIVE_SHA256 = "1c3bedc0c65fd20d0d1c885293beba2d7ab5dcd4281e50d6e81698fa7f0a6c7b"
IDS = ("106-10", "110-58", "114-27", "122-36", "231-30", "279-68")


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def format_of(reader):
    return {"channels": reader.getnchannels(), "sample_width_bytes": reader.getsampwidth(),
            "sample_rate_hz": reader.getframerate(), "frames": reader.getnframes()}


def audit(archive, ffmpeg):
    archive = pathlib.Path(archive)
    actual = sha(archive)
    if actual != ARCHIVE_SHA256:
        raise ValueError("Sample archive SHA-256 does not match the pinned source")
    version = subprocess.check_output([ffmpeg, "-version"], text=True).splitlines()[0]
    output = []
    with tempfile.TemporaryDirectory(prefix="arvo-mana-audit-") as directory, zipfile.ZipFile(archive) as z:
        tmp = pathlib.Path(directory)
        for sample_id in IDS:
            source, wav, pcm = [tmp / (sample_id + suffix) for suffix in (".source.wav", ".16k.wav", ".pcm")]
            source.write_bytes(z.read(sample_id + ".wav"))
            with wave.open(str(source), "rb") as f:
                source_format = format_of(f)
            subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-y", "-i", str(source),
                            "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)], check=True)
            subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-y", "-i", str(wav),
                            "-f", "s16le", str(pcm)], check=True)
            with wave.open(str(wav), "rb") as f:
                converted = format_of(f)
                wav_data = f.readframes(f.getnframes())
            pcm_data = pcm.read_bytes()
            if (converted["channels"], converted["sample_width_bytes"], converted["sample_rate_hz"]) != (1, 2, 16000):
                raise ValueError("Unexpected conversion format: " + sample_id)
            if len(pcm_data) != 2 * converted["frames"] or not pcm_data or pcm_data != wav_data:
                raise ValueError("PCM does not match WAV data: " + sample_id)
            samples = array.array("h")
            samples.frombytes(pcm_data)
            if sys.byteorder != "little":
                samples.byteswap()
            peak = max(map(abs, samples))
            rms = math.sqrt(sum(x * x for x in samples) / len(samples))
            output.append({"id": sample_id, "source_format": source_format, "converted_format": converted,
                           "duration_seconds": round(len(samples) / 16000, 3),
                           "rms": round(rms / 32768, 5), "peak": round(peak / 32768, 5),
                           "full_scale_samples": sum(abs(x) >= 32767 for x in samples),
                           "pcm_equal_to_wav_data": True, "wav_sha256": sha(wav)})
    return {"dataset": "ManaTTS sample archive: 6 pilot inputs, not the 22 Neyshekar clips",
            "archive_sha256": actual, "ffmpeg_version": version, "samples": output,
            "scope": "Input format and signal statistics only; no inference or listening was done."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=pathlib.Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--report", type=pathlib.Path, help="Optional JSON path; do not commit sample data")
    args = parser.parse_args()
    report = json.dumps(audit(args.archive, args.ffmpeg), ensure_ascii=False, indent=2) + "\n"
    if args.report:
        args.report.write_text(report, encoding="utf-8")
    else:
        print(report, end="")


if __name__ == "__main__":
    main()
