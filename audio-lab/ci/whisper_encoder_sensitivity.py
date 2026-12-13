#!/usr/bin/env python3
"""Compare local encoder outputs across ORT settings and one-ULP inputs.

Not a proof of numerical correctness. Inputs and output statistics are private.
"""
import argparse
import json
import pathlib
import re
import numpy as np
import onnxruntime as ort
from whisper_ort_crosscheck import EXPECTED, sha


def differences(a, b):
    if a.shape != b.shape or not np.isfinite(a).all() or not np.isfinite(b).all():
        raise ValueError('Invalid tensor pair')
    d = np.abs(a.astype(np.float64) - b.astype(np.float64))
    return {'max_abs': float(d.max()), 'mean_abs': float(d.mean()),
            'different_elements': int(np.count_nonzero(d)), 'elements': int(d.size)}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('model', type=pathlib.Path)
    ap.add_argument('original', type=pathlib.Path)
    ap.add_argument('perturbed', type=pathlib.Path)
    ap.add_argument('output', type=pathlib.Path)
    args = ap.parse_args()
    model = args.model / 'onnx' / 'encoder_model_quantized.onnx'
    if sha(model) != EXPECTED[model.name]:
        raise ValueError('Model hash mismatch')
    a = json.loads((args.original / 'features.json').read_text(encoding='utf-8'))
    b = json.loads((args.perturbed / 'features.json').read_text(encoding='utf-8'))
    other = {x['id']: x for x in b}
    if not a or len(other) != len(b) or len(a) != len(other) or {x['id'] for x in a} != set(other):
        raise ValueError('Input IDs mismatch or duplicate')
    sessions = []
    for disabled in (False, True):
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        if disabled:
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
        sessions.append(ort.InferenceSession(str(model), opts, providers=['CPUExecutionProvider']))
    rows = []
    for row in a:
        ident = row['id']
        r = other[ident]
        if not re.fullmatch(r'[A-Za-z0-9_-]+', ident) or row['wav_sha256'] != r['wav_sha256'] or r.get('parent_features_sha256') != row['features_sha256']:
            raise ValueError('Unexpected identity/feature lineage')
        arrays = []
        for directory, info in ((args.original, row), (args.perturbed, r)):
            file = directory / (ident + '.f32')
            if sha(file) != info['features_sha256']:
                raise ValueError('Unexpected feature bytes')
            x = np.fromfile(file, dtype='<f4').reshape(1, 80, 3000)
            if not np.isfinite(x).all():
                raise ValueError('Invalid input')
            arrays.append(x)
        # Grid: rows=optimization default/off; columns=original/perturbed.
        hidden = [[sess.run(['last_hidden_state'], {'input_features': x})[0] for x in arrays] for sess in sessions]
        rows.append({'id': ident, 'input': differences(*arrays),
                     'default_input_effect': differences(*hidden[0]),
                     'unoptimized_input_effect': differences(*hidden[1]),
                     'original_optimization_effect': differences(hidden[0][0], hidden[1][0]),
                     'perturbed_optimization_effect': differences(hidden[0][1], hidden[1][1])})
        print(ident, json.dumps(rows[-1]['default_input_effect']))
    args.output.write_text(json.dumps({'ort_version': ort.__version__, 'threads': 1, 'results': rows}, indent=2) + '\n')


if __name__ == '__main__':
    main()
