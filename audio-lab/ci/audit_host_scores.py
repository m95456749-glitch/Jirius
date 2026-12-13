#!/usr/bin/env python3
"""Cross-check host report edit distances with rapidfuzz (not normalization).

Run with rapidfuzz installed: python audit_host_scores.py report1.json report2.json
Input reports remain local. Only aggregate counts and disagreements are printed.
"""
import argparse
import collections
import json
from pathlib import Path
from rapidfuzz.distance import Levenshtein
from score_normalization_audit import counts, normalize


def audit(report):
    rows = report.get('results')
    if not isinstance(rows, list) or not rows:
        raise ValueError('Expected nonempty results')
    totals = collections.Counter()
    mismatch = 0
    for row in rows:
        actual = counts(row['reference'], row['hypothesis'], True)
        ref = normalize(row['reference'], True)
        hyp = normalize(row['hypothesis'], True)
        independent = {
            'word_errors': Levenshtein.distance(ref.split(), hyp.split()),
            'reference_words': len(ref.split()),
            'char_errors': Levenshtein.distance(ref.replace(' ', ''), hyp.replace(' ', '')),
            'reference_chars': len(ref.replace(' ', '')),
        }
        mismatch += actual != independent
        totals.update(independent)
    return {'samples': len(rows), 'mismatches': mismatch, **totals,
            'wer': totals['word_errors'] / totals['reference_words'],
            'cer': totals['char_errors'] / totals['reference_chars'],
            'note': 'independent distance; shared normalization and references are not independently validated'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reports', nargs='+', type=Path)
    args = parser.parse_args()
    result = {str(p): audit(json.loads(p.read_text(encoding='utf-8'))) for p in args.reports}
    print(json.dumps(result, indent=2))
    if any(x['mismatches'] for x in result.values()):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
