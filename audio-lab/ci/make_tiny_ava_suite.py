#!/usr/bin/env python3
"""Produce a local listening ZIP from pinned tiny-ava files. No model is bundled.

NODE_PATH must locate onnxruntime-web@1.20.1. Each sample starts a fresh Node
process: synthesis_seconds excludes loading, wall_seconds_including_load does not.
Outputs are not evidence of intelligibility or naturalness without listening.
"""
import argparse
import csv
import hashlib
import json
import pathlib
import subprocess
import tempfile
import wave
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets_root", type=pathlib.Path)
    parser.add_argument("worker", type=pathlib.Path)
    parser.add_argument("output_zip", type=pathlib.Path)
    parser.add_argument("--voice", default="mana", choices=["mana", "parisa", "voa_man", "en_f2"])
    args = parser.parse_args()
    sentences = json.loads((ROOT / "tiny_ava_listening_sentences.json").read_text(encoding="utf8"))
    if len(sentences) < 10 or len({x["id"] for x in sentences}) != len(sentences):
        raise ValueError("Need at least 10 uniquely identified sentences")
    args.output_zip.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="tiny-ava-listen-") as tmp:
        dest = pathlib.Path(tmp)
        results = []
        for item in sentences:
            wav = dest / (item["id"] + ".wav")
            completed = subprocess.run(["node", str(ROOT / "bench_tiny_ava.cjs"), str(args.assets_root), str(args.worker),
                                        str(wav), item["text"], args.voice], check=True, capture_output=True, text=True)
            measured = json.loads(completed.stdout)
            with wave.open(str(wav), "rb") as audio:
                if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, 24000) or not audio.getnframes():
                    raise ValueError("Unexpected WAV format " + item["id"])
                duration = audio.getnframes() / audio.getframerate()
            if measured["peak"] <= 0 or measured["rms"] <= 0:
                raise ValueError("Silent output " + item["id"])
            results.append({**item, "wav": wav.name, "sha256": hashlib.sha256(wav.read_bytes()).hexdigest(),
                            "audio_seconds": duration, **measured})
            print(item["id"], round(duration, 2), round(measured["stats"]["totalSec"], 3), flush=True)
        report = {"scope": "host-only synthetic samples; listening and Android not evaluated", "voice": args.voice,
                  "runtime": "onnxruntime-web 1.20.1, one fresh Node process per sentence",
                  "data_bytes_excluding_runtime": 48253760, "results": results}
        (dest / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
        with (dest / "scorecard.csv").open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["id", "heard_transcript_before_reading_reference", "intelligibility_1_to_5", "naturalness_1_to_5", "pronunciation_errors", "notes"])
            writer.writerows([[x["id"], "", "", "", "", ""] for x in sentences])
        (dest / "README.txt").write_text(
            "Tiny-ava v2 — independent Persian listening package\n\n"
            "Listen to each numbered WAV before reading its reference in report.json. "
            "Write what you hear and rate intelligibility/naturalness from 1 (poor) to 5 (excellent) in scorecard.csv. "
            "Record pronunciation errors and playback device. The files are synthesized, not human recordings. "
            "No human listening score or Android result is asserted. One voice, one speaker and this short selection cannot establish general quality.\n\n"
            "Voice: " + args.voice + ". 24 kHz, mono, PCM16. report.json contains sentence, category, per-file SHA-256, duration, "
            "per-sentence G2P/TTS timing and process final RSS; timings are host-only and fresh-load wall time includes startup/load.\n\n"
            "Model/code origin: https://github.com/mallahyari/tiny-ava/tree/188fd27c7df8a3672f06ccc172885916256b87e6\n"
            "Model: https://huggingface.co/mehdi-hf/tiny-ava\n"
            "Attribution requested by upstream: Powered by tiny-ava (Mehdi Allahyari / OncillaAI), https://huggingface.co/mehdi-hf/tiny-ava\n"
            "Upstream identifies tiny-ava model weights as CC BY 4.0, its code as Apache-2.0, and Persian G2P as MIT. "
            "Data and other dependencies have separate provenance; verify notices and rights for any redistribution/integration. "
            "No model weights or runtime are included in this package.\n", encoding="utf8")
        with zipfile.ZipFile(args.output_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for path in sorted(dest.iterdir()):
                z.write(path, path.name)
    print("Wrote", args.output_zip)


if __name__ == "__main__":
    main()
