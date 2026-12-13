#!/usr/bin/env python3
"""Compare historical and diacritic-stripped scoring, without changing old results.

Input: the retained Neyshekar quality.json from run 49059467897. No model or
network required. Raw references/hypotheses stay in the input file locally.
"""
import argparse
import collections
import json
import pathlib
import unicodedata


def normalize(text, remove_arabic_marks=False):
    text = unicodedata.normalize("NFKC", text).lower()
    if remove_arabic_marks:
        # Remove combining Arabic marks rather than converting them into spaces.
        text = "".join(c for c in text if not (0x064B <= ord(c) <= 0x065F or ord(c) == 0x0670))
    text = text.translate(str.maketrans({"ي": "ی", "ك": "ک", "\u200c": " "}))
    return " ".join("".join(c if c.isalnum() or c.isspace() else " " for c in text).split())


def distance(a, b):
    prior = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        row = [i]
        for j, y in enumerate(b, 1):
            row.append(min(row[-1] + 1, prior[j] + 1, prior[j - 1] + (x != y)))
        prior = row
    return prior[-1]


def counts(reference, hypothesis, remove_arabic_marks=False):
    r = normalize(reference, remove_arabic_marks)
    h = normalize(hypothesis, remove_arabic_marks)
    rc, hc = r.replace(" ", ""), h.replace(" ", "")
    if not r.split() or not rc:
        raise ValueError("Empty normalized reference")
    return {"word_errors": distance(r.split(), h.split()), "reference_words": len(r.split()),
            "char_errors": distance(rc, hc), "reference_chars": len(rc)}


def audit(report):
    if not isinstance(report.get("results"), list) or not report["results"]:
        raise ValueError("Expected a nonempty results array")
    groups = collections.defaultdict(lambda: {"rows": 0, "historical": collections.Counter(),
                                               "without_arabic_marks": collections.Counter(),
                                               "changed_ids": []})
    seen = set()
    for row in report["results"]:
        group = (row["strategy"], row["mode"])
        key = (row["id"], *group)
        if key in seen:
            raise ValueError("Duplicate sample/mode/strategy: " + repr(key))
        seen.add(key)
        baseline = counts(row["reference"], row["hypothesis"])
        if baseline["word_errors"] != row["errors"] or baseline["reference_words"] != row["reference_words"]:
            raise ValueError("Historical scoring mismatch for sample " + str(row["id"]))
        alternative = counts(row["reference"], row["hypothesis"], True)
        bucket = groups[group]
        bucket["rows"] += 1
        bucket["historical"].update(baseline)
        bucket["without_arabic_marks"].update(alternative)
        if baseline != alternative:
            bucket["changed_ids"].append(row["id"])
    output = {}
    for (strategy, mode), bucket in sorted(groups.items()):
        entry = {"samples": bucket["rows"], "changed_ids": bucket["changed_ids"]}
        for name in ("historical", "without_arabic_marks"):
            numbers = dict(bucket[name])
            numbers["wer"] = numbers["word_errors"] / numbers["reference_words"]
            numbers["cer"] = numbers["char_errors"] / numbers["reference_chars"]
            entry[name] = numbers
        output[strategy + "/" + mode] = entry
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("quality_json", type=pathlib.Path)
    args = parser.parse_args()
    report = json.loads(args.quality_json.read_text(encoding="utf-8"))
    print(json.dumps(audit(report), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
