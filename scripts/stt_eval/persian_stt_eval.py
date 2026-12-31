#!/usr/bin/env python3
"""Repeatable text evaluator for STT output (NEX-M6-01 C). It never reads audio.

Input: a JSON-lines manifest. Each row is an object:
  id              unique string
  lang            "fa" or "en"
  source          "synthetic" (text-only, for checking the metrics) or "consented_clip"
  consent_ref     required for consented_clip: the consent record identifier (not the audio)
  reference       the reference transcript
  hypothesis_raw  the raw STT text, before any app normalization

It reports CER and WER on three variants: raw, y/k-unified (the app's normalizePersianTranscript
rule: ي->ی, ك->ک) and y/k-unified plus digit-script unification. It also classifies the difference
between reference and raw text, so orthography (y/k, digit script, ZWNJ) is kept apart from word
and number errors.

Default output is aggregate numbers only. Transcript text is printed only with --show-text.
A synthetic-only run never reports a quality result: its status is PRE_EVALUATION_HARNESS_READY.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter

YK_MAP = str.maketrans({"ي": "ی", "ك": "ک"})
DIGIT_MAP = str.maketrans({**{chr(0x06F0 + i): str(i) for i in range(10)},
                           **{chr(0x0660 + i): str(i) for i in range(10)}})
ZWNJ = "\u200c"
LANGS = ("fa", "en")
SOURCES = ("synthetic", "consented_clip")


def normalize_yk(text: str) -> str:
    return text.translate(YK_MAP)


def normalize_digits(text: str) -> str:
    return text.translate(DIGIT_MAP)


def _squash(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _levenshtein(a: list, b: list) -> int:
    previous = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        current = [i]
        for j, y in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (x != y)))
        previous = current
    return previous[-1]


def char_edits(ref: str, hyp: str) -> tuple[int, int]:
    r, h = list(_squash(ref)), list(_squash(hyp))
    return _levenshtein(r, h), len(r)


def word_edits(ref: str, hyp: str) -> tuple[int, int]:
    r, h = _squash(ref).split(" "), _squash(hyp).split(" ")
    r, h = ([t for t in r if t], [t for t in h if t])
    return _levenshtein(r, h), len(r)


def cer(ref: str, hyp: str) -> float:
    edits, length = char_edits(ref, hyp)
    return edits / length if length else (0.0 if not _squash(hyp) else 1.0)


def wer(ref: str, hyp: str) -> float:
    edits, length = word_edits(ref, hyp)
    return edits / length if length else (0.0 if not _squash(hyp) else 1.0)


def word_counts(ref: str, hyp: str) -> dict:
    """Substitution / insertion / deletion counts from the word-level alignment."""
    r, h = [t for t in _squash(ref).split(" ") if t], [t for t in _squash(hyp).split(" ") if t]
    n, m = len(r), len(h)
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] != h[j - 1]))
    counts = {"sub": 0, "ins": 0, "del": 0}
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and d[i][j] == d[i - 1][j - 1] + (r[i - 1] != h[j - 1]):
            counts["sub"] += r[i - 1] != h[j - 1]
            i, j = i - 1, j - 1
        elif i > 0 and d[i][j] == d[i - 1][j] + 1:
            counts["del"] += 1
            i -= 1
        else:
            counts["ins"] += 1
            j -= 1
    return counts


def classify(ref: str, raw: str) -> list[str]:
    """Error classes for the raw text against the reference. Empty when they match exactly."""
    if _squash(ref) == _squash(raw):
        return []
    classes: set[str] = set()
    yk_changed = normalize_yk(raw) != raw
    if _squash(normalize_yk(raw)) == _squash(ref):
        return ["orthography_yk"]
    if _squash(normalize_digits(normalize_yk(raw))) == _squash(normalize_digits(normalize_yk(ref))):
        # Same words and numbers once digit script is unified: only the digit characters differ.
        return ["digit_script"] + (["orthography_yk"] if yk_changed else [])
    n_ref = _squash(normalize_digits(normalize_yk(ref)))
    n_hyp = _squash(normalize_digits(normalize_yk(raw)))
    if n_ref.replace(ZWNJ, "") == n_hyp.replace(ZWNJ, "") and n_ref != n_hyp:
        return ["zwnj"]
    counts = word_counts(n_ref, n_hyp)
    if counts["sub"]:
        has_digits = bool(re.search(r"\d", n_ref))
        classes.add("number" if has_digits else "word_sub")
    if counts["ins"]:
        classes.add("word_ins")
    if counts["del"]:
        classes.add("word_del")
    if yk_changed:
        classes.add("orthography_yk")
    return sorted(classes)


def validate(row: dict, line_no: int) -> None:
    where = f"line {line_no}"
    if not isinstance(row.get("id"), str) or not row["id"]:
        raise ValueError(f"{where}: id is required")
    if row.get("lang") not in LANGS:
        raise ValueError(f"{where}: lang must be fa or en")
    if row.get("source") not in SOURCES:
        raise ValueError(f"{where}: source must be synthetic or consented_clip")
    if row["source"] == "consented_clip" and not (isinstance(row.get("consent_ref"), str) and row["consent_ref"].strip()):
        raise ValueError(f"{where}: consented_clip requires a non-empty consent_ref")
    if not isinstance(row.get("reference"), str) or not row["reference"].strip():
        raise ValueError(f"{where}: reference is required")
    if not isinstance(row.get("hypothesis_raw"), str):
        raise ValueError(f"{where}: hypothesis_raw is required")


def evaluate(rows: list[dict], show_text: bool = False) -> dict:
    by_lang: dict[str, dict] = {}
    per_clip = []
    for row in rows:
        lang, ref, raw = row["lang"], row["reference"], row["hypothesis_raw"]
        normalized = normalize_digits(normalize_yk(raw))
        ref_norm = normalize_digits(normalize_yk(ref))
        entry = by_lang.setdefault(lang, {"clips": 0, "classes": Counter(), "edits": {}})
        entry["clips"] += 1
        for name, hyp in (("raw", raw), ("normalized", normalized)):
            for metric, fn in (("cer", char_edits), ("wer", word_edits)):
                e, length = fn(ref, hyp) if name == "raw" else fn(ref_norm, hyp)
                acc = entry["edits"].setdefault(f"{metric}_{name}", [0, 0])
                acc[0] += e
                acc[1] += length
        classes = classify(ref, raw)
        entry["classes"].update(classes)
        clip = {"id": row["id"], "lang": lang, "source": row["source"], "classes": classes}
        if show_text:
            clip.update({"reference": ref, "hypothesis_raw": raw})
        per_clip.append(clip)
    summary = {}
    for lang, entry in sorted(by_lang.items()):
        out = {"clips": entry["clips"], "error_classes": dict(sorted(entry["classes"].items()))}
        for key, (edits, length) in sorted(entry["edits"].items()):
            out[key] = round(edits / length, 4) if length else None
        summary[lang] = out
    synthetic_only = all(r["source"] == "synthetic" for r in rows)
    status = "PRE_EVALUATION_HARNESS_READY" if synthetic_only else "MEASURED_ON_CONSENTED_TEXT_CLIPS"
    report = {"status": status, "synthetic_only": synthetic_only, "clips": len(rows),
              "by_language": summary,
              "note": "Text-only metrics. Not on-device audio quality; needs consented real clips for a Persian accuracy claim."}
    if show_text:
        report["per_clip"] = per_clip
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("manifest")
    parser.add_argument("--show-text", action="store_true", help="include reference and raw transcripts in the output")
    args = parser.parse_args(argv)
    rows = []
    with open(args.manifest, encoding="utf-8") as fh:
        for line_no, line in enumerate(fh, 1):
            if not line.strip():
                continue
            row = json.loads(line)
            try:
                validate(row, line_no)
            except ValueError as error:
                print(f"error: {error}", file=sys.stderr)
                return 2
            rows.append(row)
    if not rows:
        print("error: manifest has no rows", file=sys.stderr)
        return 2
    print(json.dumps(evaluate(rows, args.show_text), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
