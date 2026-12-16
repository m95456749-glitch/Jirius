#!/usr/bin/env python3
"""Convert the six pinned public ManaTTS clips for matched STT host testing."""
import argparse
import hashlib
import json
import pathlib
import subprocess
import zipfile

IDS = ["106-10", "110-58", "114-27", "122-36", "231-30", "279-68"]
ARCHIVE_SHA256 = "1c3bedc0c65fd20d0d1c885293beba2d7ab5dcd4281e50d6e81698fa7f0a6c7b"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=pathlib.Path)
    parser.add_argument("output_dir", type=pathlib.Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()
    if hashlib.sha256(args.archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("ManaTTS archive checksum mismatch")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    with zipfile.ZipFile(args.archive) as z:
        for ident in IDS:
            source = args.output_dir / (ident + ".source.wav")
            wav = args.output_dir / (ident + ".wav")
            source.write_bytes(z.read(ident + ".wav"))
            subprocess.run([args.ffmpeg, "-v", "error", "-y", "-i", str(source), "-ac", "1", "-ar", "16000",
                            "-c:a", "pcm_s16le", str(wav)], check=True)
            rows.append({"id": ident, "wav": wav.name, "reference": z.read(ident + ".txt").decode("utf8").strip()})
    (args.output_dir / "manifest.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
