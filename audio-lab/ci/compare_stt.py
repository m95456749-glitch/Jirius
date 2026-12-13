#!/usr/bin/env python3
"""Compare host STT reports only when sample IDs, WAV hashes and references match."""
import argparse
import collections
import json
import math
import pathlib

from score_normalization_audit import counts


def index(report):
    rows = report.get("results")
    if not isinstance(rows, list) or not rows:
        raise ValueError("Expected nonempty results")
    result = {}
    for row in rows:
        ident = row["id"]
        if ident in result:
            raise ValueError("Duplicate id: " + str(ident))
        digest = row.get("wav_sha256")
        if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("Invalid audio hash")
        for field in ("audio_seconds", "decode_seconds"):
            value = row.get(field)
            if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value) or value <= 0:
                raise ValueError("Invalid " + field)
        counts(row["reference"], row["hypothesis"], True)
        result[ident] = row
    return result


def compare(first, second):
    a, b = index(first), index(second)
    if set(a) != set(b):
        raise ValueError("Sample IDs differ")
    for ident in a:
        for key in ("wav_sha256", "reference", "audio_seconds"):
            if a[ident][key] != b[ident][key]:
                raise ValueError(f"{ident}: mismatched {key}")
    summaries = {}
    pairs = []
    for ident in a:
        pairs.append({"id": ident, "wav_sha256": a[ident]["wav_sha256"], "reference": a[ident]["reference"],
                      "audio_seconds": a[ident]["audio_seconds"],
                      "hypotheses": {name: row[ident]["hypothesis"] for name, row in (("first", a), ("second", b))},
                      "counts": {name: counts(row[ident]["reference"], row[ident]["hypothesis"], True)
                                 for name, row in (("first", a), ("second", b))}})
    for name, report, rows in (("first", first, a), ("second", second, b)):
        totals = collections.Counter()
        for row in rows.values():
            totals.update(counts(row["reference"], row["hypothesis"], True))
        audio_seconds = sum(r["audio_seconds"] for r in rows.values())
        decode_seconds = sum(r["decode_seconds"] for r in rows.values())
        summaries[name] = {"engine": report["engine"], "samples": len(rows), **totals,
                           "wer": totals["word_errors"] / totals["reference_words"],
                           "cer": totals["char_errors"] / totals["reference_chars"],
                           "audio_seconds": audio_seconds, "decode_seconds": decode_seconds,
                           "real_time_factor": decode_seconds / audio_seconds,
                           "load_seconds": report["load_seconds"],
                           "peak_rss_kib_linux": report["peak_rss_kib_linux"]}
    return {"normalization": "NFKC, lower, remove Arabic marks, map Arabic yeh/kaf, ZWNJ as space; punctuation removed, no numeric or spelling folding; CER excludes spaces",
            "scope": "same input audio and references, host-only; runtimes and implementations differ",
            "summary": summaries, "results": pairs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("first", type=pathlib.Path)
    parser.add_argument("second", type=pathlib.Path)
    parser.add_argument("output", type=pathlib.Path)
    args = parser.parse_args()
    result = compare(json.loads(args.first.read_text(encoding="utf8")), json.loads(args.second.read_text(encoding="utf8")))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    print(json.dumps(result["summary"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
