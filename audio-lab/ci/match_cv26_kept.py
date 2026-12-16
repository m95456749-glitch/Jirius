#!/usr/bin/env python3
"""Match the existing fixture to CV26-clean kept rows by exact WAV bytes only.

The mirror report and mirrored WAVs must be provided locally. Never search by
transcript or infer speaker identity from voice. Output contains pseudonymous
source IDs and paths and must remain local, subject to the data terms.
"""
import argparse
import csv
import hashlib
import json
import pathlib
import re

EXPECTED_KEPT_SHA256 = 'f3633e017ec5342201cd7ca68b6dbacdf0a781bb50a756b95fd7c91d1e303b09'


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def match(kept, mirror_root, provenance, expected_sha=EXPECTED_KEPT_SHA256):
    if sha(kept) != expected_sha:
        raise ValueError('kept.csv SHA256 mismatch')
    clips = provenance.get('clips')
    if not isinstance(clips, list) or not clips:
        raise ValueError('Missing fixture provenance')
    by_hash = {}
    for clip in clips:
        ident, h = clip['id'], clip['source_sha256']
        if not isinstance(ident, str) or not ident or not isinstance(h, str) or not re.fullmatch(r'[0-9a-f]{64}', h) or h in by_hash:
            raise ValueError('Invalid or duplicate fixture hash')
        by_hash[h] = ident
    if len({x['id'] for x in clips}) != len(clips):
        raise ValueError('Duplicate fixture ID')
    root = mirror_root.resolve()
    candidates = {c['id']: [] for c in clips}
    checked = missing = 0
    seen_paths = set()
    with kept.open('r', encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        required = {'output_audio', 'source_audio', 'client_id'}
        if not reader.fieldnames or not required.issubset(reader.fieldnames):
            raise ValueError('Unexpected kept.csv schema; inspect manually, do not guess')
        for row in reader:
            rel = pathlib.PurePosixPath(row['output_audio'])
            if rel.is_absolute() or not rel.parts or any(p in ('.', '..') for p in rel.parts) or '\\' in row['output_audio']:
                raise ValueError('Unsafe output path')
            target = (root / pathlib.Path(*rel.parts)).resolve()
            if root not in target.parents:
                raise ValueError('Output path escapes root')
            if str(rel) in seen_paths:
                raise ValueError('Duplicate output_audio in kept.csv')
            seen_paths.add(str(rel))
            if not target.is_file():
                missing += 1
                continue
            checked += 1
            digest = sha(target)
            if digest in by_hash:
                speaker = row['client_id'].strip()
                source = row['source_audio'].strip()
                if not speaker or not source:
                    raise ValueError('Matched row lacks source speaker/path')
                candidates[by_hash[digest]].append({'output_audio': str(rel), 'source_audio': source,
                                                   'client_id': speaker, 'audio_sha256': digest})
    unique = {ident: matches[0] for ident, matches in candidates.items() if len(matches) == 1}
    ambiguous = sorted(ident for ident, matches in candidates.items() if len(matches) > 1)
    return {'kept_sha256': expected_sha, 'fixture_count': len(clips), 'mirror_files_checked': checked,
            'mirror_files_absent': missing, 'matched_count': len(unique),
            'distinct_source_speaker_ids': len({r['client_id'] for r in unique.values()}),
            'ambiguous_count': len(ambiguous), 'ambiguous_ids': ambiguous, 'matches': unique,
            'note': 'source IDs are pseudonymous metadata, not real identities; exact WAV bytes required'}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('kept', type=pathlib.Path)
    ap.add_argument('mirror_root', type=pathlib.Path)
    ap.add_argument('provenance', type=pathlib.Path)
    ap.add_argument('output', type=pathlib.Path)
    args = ap.parse_args()
    if not args.mirror_root.is_dir():
        raise ValueError('Mirror root must exist')
    result = match(args.kept, args.mirror_root, json.loads(args.provenance.read_text(encoding='utf-8')))
    if result['fixture_count'] != 37:
        raise ValueError('Expected the existing 37-clip fixture')
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print('matched:', result['matched_count'], '/ 37; distinct source IDs:', result['distinct_source_speaker_ids'],
          '; ambiguous:', result['ambiguous_count'], '; missing mirror WAVs:', result['mirror_files_absent'])


if __name__ == '__main__':
    main()
