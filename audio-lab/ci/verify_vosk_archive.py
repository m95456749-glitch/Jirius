#!/usr/bin/env python3
"""Compare an independently obtained Vosk ZIP to a pinned extracted-file manifest.

This is an offline byte-identity check, not proof of official origin or license.
The ZIP is read without extraction. README/test differences are reported separately;
all inference files in the manifest must match and no extra inference file is allowed.
"""
import argparse
import hashlib
import json
import pathlib
import sys
import zipfile

ROOT = "vosk-model-small-fa-0.42/"
ARCHIVE_SHA256 = "977cb5faa538f3a835ccfd35f5f6d8284b5c450b89c700b9bd4736b66536ad46"
ARCHIVE_BYTES = 53431220


def optional(path):
    return path == "README" or path.startswith("test/")


def digest(stream):
    sha = hashlib.sha256()
    size = 0
    while chunk := stream.read(1024 * 1024):
        sha.update(chunk)
        size += len(chunk)
    return size, sha.hexdigest()


def verify(archive, manifest, expected_sha=ARCHIVE_SHA256, expected_bytes=ARCHIVE_BYTES):
    with open(archive, "rb") as f:
        archive_size, archive_hash = digest(f)
    if (archive_size, archive_hash) != (expected_bytes, expected_sha):
        raise ValueError("archive size/SHA-256 mismatch; refuse to inspect as the pinned mirror archive")
    files = manifest["files"]
    if not files or not any(not optional(p) for p in files):
        raise ValueError("empty inference manifest")
    seen = set()
    match, missing, mismatch, extra = [], [], [], []
    optional_differences = []
    with zipfile.ZipFile(archive) as z:
        for entry in z.infolist():
            name = entry.filename
            if not name.startswith(ROOT):
                raise ValueError(f"unexpected ZIP root: {name}")
            rel = name[len(ROOT):]
            if not rel:
                continue
            if rel.startswith("/") or "\\" in rel or any(part in (".", "..", "") for part in rel.rstrip("/").split("/")):
                raise ValueError(f"unsafe ZIP path: {name}")
            if entry.is_dir():
                continue
            if rel in seen:
                raise ValueError(f"duplicate ZIP entry: {name}")
            seen.add(rel)
            if rel not in files:
                (optional_differences if optional(rel) else extra).append(rel)
                continue
            expected = files[rel]
            # Bound decompression by the pinned expected uncompressed size.
            if entry.file_size != expected["bytes"]:
                (optional_differences if optional(rel) else mismatch).append(rel)
                continue
            with z.open(entry) as f:
                actual = digest(f)
            if actual != (expected["bytes"], expected["sha256"]):
                (optional_differences if optional(rel) else mismatch).append(rel)
            else:
                match.append(rel)
    for rel in files.keys() - seen:
        (optional_differences if optional(rel) else missing).append(rel)
    return {"archive_sha256": archive_hash, "archive_bytes": archive_size,
            "inference_files_match": not (missing or mismatch or extra),
            "matched_files": sorted(match), "missing_inference_files": sorted(missing),
            "mismatched_inference_files": sorted(mismatch), "extra_inference_files": sorted(extra),
            "optional_differences": sorted(optional_differences),
            "caution": "Byte identity to this mirror archive is not independent proof of official provenance or license."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=pathlib.Path)
    parser.add_argument("--manifest", type=pathlib.Path,
                        default=pathlib.Path(__file__).parent / "results/vosk-mirror-file-hashes.json")
    args = parser.parse_args()
    try:
        report = verify(args.archive, json.loads(args.manifest.read_text(encoding="utf-8")))
    except (OSError, KeyError, ValueError, zipfile.BadZipFile) as e:
        print(f"Verification failed: {e}", file=sys.stderr)
        return 2
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["inference_files_match"] else 1


if __name__ == "__main__":
    sys.exit(main())
