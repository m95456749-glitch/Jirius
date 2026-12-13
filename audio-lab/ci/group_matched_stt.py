#!/usr/bin/env python3
"""Group two strictly matched STT reports by explicit speaker and register.

Metadata JSON is a list of {id, speaker_id, register}, one per sample. Register
is standard, colloquial or unknown; no automatic inference or dropped rows.
Speakers are anonymous dataset identifiers, not inferred identities.
"""
import argparse
import collections
import json
import pathlib

from compare_stt import compare


def summarize(first, second, metadata):
    paired = compare(first, second)  # rejects unequal audio, reference, duration or IDs
    if not isinstance(metadata, list):
        raise ValueError("Metadata must be a list")
    index = {}
    for row in metadata:
        if not isinstance(row, dict):
            raise ValueError("Invalid metadata row")
        ident, speaker, register = (row.get(k) for k in ("id", "speaker_id", "register"))
        if not isinstance(ident, str) or not ident or ident in index:
            raise ValueError("Missing or duplicate metadata ID")
        if not isinstance(speaker, str) or not speaker.strip():
            raise ValueError("Missing anonymous speaker ID")
        if register not in ("standard", "colloquial", "unknown"):
            raise ValueError("Invalid register")
        index[ident] = row
    if set(index) != {row["id"] for row in paired["results"]}:
        raise ValueError("Metadata IDs do not match reports")
    groups = {"speaker_id": collections.defaultdict(list), "register": collections.defaultdict(list)}
    for row in paired["results"]:
        for dimension in groups:
            groups[dimension][index[row["id"]][dimension]].append(row)
    out = {}
    for dimension, buckets in groups.items():
        out[dimension] = {}
        for key, rows in sorted(buckets.items()):
            entry = {"samples": len(rows), "ids": [r["id"] for r in rows], "engines": {}}
            for name in ("first", "second"):
                totals = collections.Counter()
                for row in rows:
                    totals.update(row["counts"][name])
                entry["engines"][name] = {**totals,
                    "wer": totals["word_errors"] / totals["reference_words"],
                    "cer": totals["char_errors"] / totals["reference_chars"]}
            out[dimension][key] = entry
    return {"normalization": paired["normalization"], "engine_order": {key: paired["summary"][key]["engine"] for key in ("first", "second")},
            "overall": paired["summary"], "groups": out}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("first", "second", "metadata", "output"):
        parser.add_argument(name, type=pathlib.Path)
    args = parser.parse_args()
    result = summarize(*(json.loads(p.read_text(encoding="utf-8")) for p in (args.first, args.second, args.metadata)))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
