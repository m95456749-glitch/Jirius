#!/usr/bin/env python3
"""Prepare the exact 37-clip Sokhan Common Voice fixture, without changing it.

This public fixture does NOT publish speaker IDs. Never infer or invent them.
Requires numpy 1.26.4 and scipy 1.13.1 for the documented 24k -> 16k conversion.
The source is checked byte-for-byte against the pinned Git commit. No network.
"""
import argparse
import csv
import hashlib
import io
import json
import pathlib
import subprocess
import wave

import numpy as np
from scipy.signal import resample_poly

COMMIT = "c57dcac75091ba968972d97c6a028ed964f9e688"


def committed(repo, path):
    return subprocess.run(["git", "-C", str(repo), "show", f"{COMMIT}:{path}"],
                          check=True, stdout=subprocess.PIPE).stdout


def prepare(repo, output):
    repo, output = repo.resolve(), output.resolve()
    if output == repo or repo in output.parents:
        raise ValueError("Output must be outside the source checkout")
    raw_manifest = committed(repo, "benchmarks/data/manifest.csv")
    if (repo / "benchmarks/data/manifest.csv").read_bytes() != raw_manifest:
        raise ValueError("Source manifest differs from pinned commit")
    rows = list(csv.DictReader(io.StringIO(raw_manifest.decode("utf-8"), newline=""), delimiter="|"))
    if len(rows) != 37 or len({r["audio_file"] for r in rows}) != 37:
        raise ValueError("Expected 37 unique clips")
    output.mkdir(parents=True, exist_ok=True)
    metadata, manifest = [], []
    for row in rows:
        relative = pathlib.PurePosixPath(row["audio_file"])
        if len(relative.parts) != 2 or relative.parts[0] != "clips" or relative.suffix != ".wav":
            raise ValueError("Unexpected clip path")
        if not row["reference"].strip():
            raise ValueError("Empty reference")
        path = "benchmarks/data/" + str(relative)
        source = committed(repo, path)
        if (repo / path).read_bytes() != source:
            raise ValueError(f"Changed source WAV: {path}")
        with wave.open(io.BytesIO(source), "rb") as w:
            if (w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getcomptype()) != (1, 2, 24000, "NONE"):
                raise ValueError(f"Unexpected source audio: {path}")
            frames = w.getnframes()
            signal = np.frombuffer(w.readframes(frames), dtype="<i2").astype(np.float64)
        if not frames or len(signal) != frames:
            raise ValueError(f"Empty or truncated source: {path}")
        pcm = np.clip(np.rint(resample_poly(signal, 2, 3)), -32768, 32767).astype("<i2")
        wav_name = relative.stem + "-16k.wav"
        dest = output / wav_name
        with wave.open(str(dest), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(pcm.tobytes())
        seconds = len(pcm) / 16000
        ident = relative.stem
        manifest.append({"id": ident, "wav": wav_name, "reference": row["reference"]})
        metadata.append({"id": ident, "source_path": path,
                         "source_sha256": hashlib.sha256(source).hexdigest(),
                         "wav_sha256": hashlib.sha256(dest.read_bytes()).hexdigest(),
                         "reference": row["reference"], "source_seconds": frames / 24000,
                         "audio_seconds": seconds, "duration_group": "short_le_4s" if seconds <= 4 else "longer_gt_4s",
                         "speaker_id": None, "human_validation": "upstream reported; not independently listened by Jirius",
                         "source_peak_abs_pcm": int(np.max(np.abs(signal))),
                         "source_rms_pcm": float(np.sqrt(np.mean(signal * signal)))})
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    provenance = {"repository": "https://github.com/Abolfazlrwm/sokhan", "commit": COMMIT,
                  "source_manifest_sha256": hashlib.sha256(raw_manifest).hexdigest(),
                  "processing": "24kHz PCM16 -> 16kHz PCM16, scipy.signal.resample_poly(2,3), float64, np.rint and clipping; original files untouched",
                  "numpy": np.__version__, "scipy": __import__("scipy").__version__,
                  "speaker_identity": "unknown for every clip; do not infer from audio", "clips": metadata}
    (output / "provenance.json").write_text(json.dumps(provenance, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return provenance


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=pathlib.Path)
    parser.add_argument("output", type=pathlib.Path)
    args = parser.parse_args()
    result = prepare(args.checkout, args.output)
    print(f"Prepared {len(result['clips'])} audio clips; speaker IDs unavailable")


if __name__ == "__main__":
    main()
