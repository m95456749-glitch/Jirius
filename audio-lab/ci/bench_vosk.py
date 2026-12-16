#!/usr/bin/env python3
"""Host-only Vosk benchmark over explicit reference/WAV pairs, not an Android test.

Manifest JSON: [{"id": "...", "wav": "path/to/16k.wav", "reference": "..."}].
WAV paths are relative to the manifest. Output contains transcripts: keep private.
"""
import argparse
import collections
import hashlib
import json
import pathlib
import resource
import time
import wave

from score_normalization_audit import counts


def load_manifest(path):
    rows = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(rows, list) or not rows:
        raise ValueError("Manifest must be a nonempty list")
    ids = set()
    for row in rows:
        if not isinstance(row.get("id"), str) or not row["id"] or row["id"] in ids:
            raise ValueError("Each sample needs a unique nonempty string id")
        ids.add(row["id"])
        if not isinstance(row.get("wav"), str) or not row["wav"]:
            raise ValueError("Missing wav path")
        if not isinstance(row.get("reference"), str):
            raise ValueError("Missing reference")
        counts(row["reference"], "", True)  # fail before inference on unusable references
    return rows


def inspect_wave(path):
    with wave.open(str(path), "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) != (1, 2, 16000, "NONE"):
            raise ValueError(f"Expected mono PCM16 16kHz WAV: {path}")
        frames = audio.getnframes()
        if not frames:
            raise ValueError(f"Empty WAV: {path}")
        return frames / 16000


def benchmark(manifest, model_path):
    from vosk import KaldiRecognizer, Model, SetLogLevel

    rows = load_manifest(manifest)
    for row in rows:
        inspect_wave(manifest.parent / row["wav"])
    SetLogLevel(-1)
    start = time.perf_counter()
    model = Model(str(model_path))
    load_seconds = time.perf_counter() - start
    results = []
    for row in rows:
        path = manifest.parent / row["wav"]
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        seconds = inspect_wave(path)
        start = time.perf_counter()
        recognizer = KaldiRecognizer(model, 16000)
        segments = []
        with wave.open(str(path), "rb") as audio:
            while data := audio.readframes(4000):
                if recognizer.AcceptWaveform(data):
                    segments.append(json.loads(recognizer.Result()).get("text", ""))
        segments.append(json.loads(recognizer.FinalResult()).get("text", ""))
        decode_seconds = time.perf_counter() - start
        hypothesis = " ".join(s for s in segments if s).strip()
        results.append({"id": row["id"], "wav_sha256": digest, "reference": row["reference"],
                        "hypothesis": hypothesis, "audio_seconds": seconds,
                        "decode_seconds": decode_seconds,
                        **counts(row["reference"], hypothesis, True)})
    totals = collections.Counter()
    for row in results:
        totals.update({k: row[k] for k in ("word_errors", "reference_words", "char_errors", "reference_chars")})
    audio_seconds = sum(r["audio_seconds"] for r in results)
    decode_seconds = sum(r["decode_seconds"] for r in results)
    return {"engine": "vosk", "scope": "host only; no Android or listening evaluation",
            "normalization": "NFKC/lowercase, Arabic marks removed, Arabic yeh/kaf, ZWNJ as space, punctuation removed; numbers and spelling unchanged; CER excludes spaces",
            "load_seconds": load_seconds, "peak_rss_kib_linux": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            "summary": {"samples": len(results), **totals,
                        "wer": totals["word_errors"] / totals["reference_words"],
                        "cer": totals["char_errors"] / totals["reference_chars"],
                        "audio_seconds": audio_seconds, "decode_seconds": decode_seconds,
                        "real_time_factor": decode_seconds / audio_seconds},
            "results": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=pathlib.Path)
    parser.add_argument("model", type=pathlib.Path)
    parser.add_argument("output", type=pathlib.Path)
    args = parser.parse_args()
    report = benchmark(args.manifest, args.model)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "results"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
