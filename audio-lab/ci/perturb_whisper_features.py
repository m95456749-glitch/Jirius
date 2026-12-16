#!/usr/bin/env python3
"""Create controlled, local float32 one-ULP perturbations; preserve original.

No audio is modified. A feature tensor is sensitive data: keep output private.
Positive and negative directions use np.nextafter, not random noise.
"""
import argparse
import hashlib
import json
import pathlib
import re
import numpy as np


def sha(data):
    return hashlib.sha256(data).hexdigest()


def variant(a, direction):
    if a.shape != (1, 80, 3000) or not np.isfinite(a).all():
        raise ValueError('Expected finite 1x80x3000 float32 input')
    if direction not in ('up', 'down'):
        raise ValueError('Invalid direction')
    target = np.float32(np.inf if direction == 'up' else -np.inf)
    result = np.nextafter(a.astype(np.float32), target)
    if not np.isfinite(result).all():
        raise ValueError('Perturbation overflow')
    return result.astype('<f4')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('source', type=pathlib.Path)
    p.add_argument('output', type=pathlib.Path)
    p.add_argument('direction', choices=('up', 'down'))
    args = p.parse_args()
    if args.output.resolve() == args.source.resolve():
        raise ValueError('Cannot overwrite input')
    rows = json.loads((args.source / 'features.json').read_text(encoding='utf-8'))
    if not isinstance(rows, list) or not rows or len({r['id'] for r in rows}) != len(rows):
        raise ValueError('Invalid metadata')
    args.output.mkdir(parents=True, exist_ok=True)
    out = []
    for r in rows:
        ident = r['id']
        if not re.fullmatch(r'[a-zA-Z0-9_-]+', ident):
            raise ValueError('Invalid ID')
        raw = (args.source / (ident + '.f32')).read_bytes()
        if sha(raw) != r['features_sha256']:
            raise ValueError('Input feature hash mismatch')
        x = np.frombuffer(raw, dtype='<f4').reshape(1, 80, 3000)
        y = variant(x, args.direction)
        delta = y.astype(np.float64) - x.astype(np.float64)
        data = y.tobytes()
        (args.output / (ident + '.f32')).write_bytes(data)
        out.append({**r, 'features_sha256': sha(data), 'parent_features_sha256': sha(raw),
                    'perturbation': 'float32 nextafter ' + args.direction,
                    'max_abs_delta': float(np.abs(delta).max()), 'mean_abs_delta': float(np.abs(delta).mean()),
                    'changed_elements': int(np.count_nonzero(delta))})
        print(f"{ident} {args.direction}: max={np.abs(delta).max():.9g} mean={np.abs(delta).mean():.9g}")
    (args.output / 'features.json').write_text(json.dumps(out, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
