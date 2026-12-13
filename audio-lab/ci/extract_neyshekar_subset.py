#!/usr/bin/env python3
"""Extract a small Neyshekar test subset locally; no inference or network.

Usage: python extract_neyshekar_subset.py INPUT.parquet OUTPUT.zip
Requires pyarrow. The original audio bytes and text are preserved. The ZIP is
sensitive data and should be shared only with the intended evaluation session.
"""
import argparse
import hashlib
import json
import pathlib
import zipfile
from collections import OrderedDict

EXPECTED = '17e367fb26aee6ab676abff20e28d9d449173e31ea4625eb45c371729c040945'
REVISION = '4e3db589fd62b4b7a71e3570ba0b18a49368afeb'


def sha_file(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def select(rows):
    groups = OrderedDict()
    seen_ids = set()
    seen_audio = set()
    for i, row in enumerate(rows):
        ident, speaker, text = row.get('id'), row.get('speaker_id'), row.get('text')
        audio = row.get('audio')
        if isinstance(ident, bool) or not isinstance(ident, int) or ident < 0 or not isinstance(speaker, str) or not speaker.strip() or not isinstance(text, str) or not text.strip() or not isinstance(audio, dict):
            continue
        data = audio.get('bytes')
        if not isinstance(data, bytes) or not data:
            continue
        digest = hashlib.sha256(data).hexdigest()
        if ident in seen_ids or digest in seen_audio:
            continue
        seen_ids.add(ident)
        seen_audio.add(digest)
        groups.setdefault(speaker, [])
        if len(groups[speaker]) < 4:
            groups[speaker].append({'id': ident, 'speaker_id': speaker, 'text': text,
                                    'audio': data, 'audio_sha256': digest,
                                    'dataset_row_index': i, 'duration_metadata': row.get('duration')})
    eligible = [v for v in groups.values() if len(v) == 4][:5]
    if len(eligible) != 5:
        raise ValueError('Fewer than five source IDs with four usable rows each')
    return [row for group in eligible for row in group]


def extract(source, output, expected=EXPECTED):
    if source.resolve() == output.resolve() or output.exists():
        raise ValueError('Output must be a new file distinct from input')
    digest = sha_file(source)
    if digest != expected:
        raise ValueError('Source SHA-256 mismatch')
    import pyarrow.parquet as pq
    pf = pq.ParquetFile(source)
    columns = ['id', 'speaker_id', 'text', 'audio', 'duration']
    if not set(columns).issubset(pf.schema_arrow.names):
        raise ValueError('Unexpected Parquet schema')
    rows = (row for batch in pf.iter_batches(columns=columns, batch_size=64) for row in batch.to_pylist())
    chosen = select(rows)
    manifest = {'source_dataset': 'sananazari/Neyshekar', 'revision': REVISION,
                'source_file': 'data/test-00000-of-00004.parquet', 'source_sha256': digest,
                'license': 'CC0-1.0', 'source_rows': pf.metadata.num_rows,
                'selection': 'first five source speaker IDs with four nonempty distinct-audio rows each, in source order',
                'samples': []}
    # Refuse to overwrite; output is not the source and audio bytes are unmodified.
    with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as z:
        for row in chosen:
            data = row.pop('audio')
            path = f"audio/{row['id']}.bin"
            z.writestr(path, data)
            manifest['samples'].append({**row, 'audio_path': path})
        z.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    return manifest


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('source', type=pathlib.Path)
    p.add_argument('output', type=pathlib.Path)
    args = p.parse_args()
    m = extract(args.source, args.output)
    print(f"Source rows: {m['source_rows']}; selected: {len(m['samples'])}; "
          f"speakers: {len({r['speaker_id'] for r in m['samples']})}")
    print(f'ZIP: {args.output} ({args.output.stat().st_size} bytes)')
    print(f'ZIP SHA-256: {sha_file(args.output)}')
    print('Original audio bytes and text kept; validate media and references after transfer.')


if __name__ == '__main__':
    main()
