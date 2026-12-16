#!/usr/bin/env python3
"""Summarize two paired reports by duration; speaker IDs remain unknown."""
import argparse
import collections
import json
import pathlib

from compare_stt import compare, index


def summarize(first, second, provenance):
    paired = compare(first, second)
    a, b = index(first), index(second)
    clips = provenance.get("clips")
    if not isinstance(clips, list):
        raise ValueError("Missing clips")
    meta = {}
    for row in clips:
        ident = row.get("id")
        if not isinstance(ident, str) or not ident or ident in meta:
            raise ValueError("Invalid/duplicate provenance ID")
        if row.get("speaker_id", "missing") is not None:
            raise ValueError("Fixture has no verified speaker IDs")
        meta[ident] = row
    if set(meta) != set(a):
        raise ValueError("Provenance IDs differ")
    groups = collections.defaultdict(list)
    for item in paired["results"]:
        ident, m = item["id"], meta[item["id"]]
        for key in ("wav_sha256", "reference", "audio_seconds"):
            if item[key] != m[key]:
                raise ValueError(f"{ident}: provenance mismatched {key}")
        group = "short_le_4s" if item["audio_seconds"] <= 4 else "longer_gt_4s"
        if m.get("duration_group") != group:
            raise ValueError(f"{ident}: duration group mismatch")
        groups[group].append(item)
    output = {}
    for group, rows in sorted(groups.items()):
        result = {"samples": len(rows), "ids": [r["id"] for r in rows], "engines": {}}
        for name, raw in (("first", a), ("second", b)):
            total = collections.Counter()
            for row in rows:
                total.update(row["counts"][name])
            duration = sum(row["audio_seconds"] for row in rows)
            elapsed = sum(raw[row["id"]]["decode_seconds"] for row in rows)
            result["engines"][name] = {**total, "wer": total["word_errors"] / total["reference_words"],
                                        "cer": total["char_errors"] / total["reference_chars"],
                                        "audio_seconds": duration, "decode_seconds": elapsed, "rtf": elapsed / duration}
        output[group] = result
    return {"normalization": paired["normalization"],
            "scope": "Exploratory duration groups, not long-form evaluation; speaker metadata unavailable",
            "engine_order": {k: paired["summary"][k]["engine"] for k in ("first", "second")},
            "overall": paired["summary"], "duration_groups": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("first", "second", "provenance", "output"):
        parser.add_argument(name, type=pathlib.Path)
    args = parser.parse_args()
    result = summarize(*(json.loads(p.read_text(encoding="utf-8")) for p in (args.first, args.second, args.provenance)))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
