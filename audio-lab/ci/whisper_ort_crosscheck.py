#!/usr/bin/env python3
"""Compare the same Whisper ONNX graphs using a separate Python ORT greedy loop.

Features and JS tokens come from local diagnostic runs. Features remain shared:
this checks inference/greedy decoding, NOT an independent audio frontend, model
weights or a proof of correctness. Results must be kept with local data.
"""
import argparse
import hashlib
import json
import pathlib
import time
import numpy as np
import onnxruntime as ort

EXPECTED = {
    'encoder_model_quantized.onnx': 'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e',
    'decoder_model_merged_quantized.onnx': '6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0',
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('model', type=pathlib.Path)
    ap.add_argument('feature_dir', type=pathlib.Path)
    ap.add_argument('js_report', type=pathlib.Path)
    ap.add_argument('output', type=pathlib.Path)
    ap.add_argument('--disable-optimization', action='store_true', help='Disable ORT graph optimizations for an additional control')
    args = ap.parse_args()
    for name, digest in EXPECTED.items():
        if sha(args.model / 'onnx' / name) != digest:
            raise ValueError(f'Model hash mismatch: {name}')
    report = json.loads(args.js_report.read_text(encoding='utf-8'))
    baseline = {r['id']: r for r in report['results'] if r['mode'] == 'baseline'}
    if len(baseline) != sum(r['mode'] == 'baseline' for r in report['results']):
        raise ValueError('Duplicate baseline ID')
    feature_info = json.loads((args.feature_dir / 'features.json').read_text(encoding='utf-8'))
    if {r['id'] for r in feature_info} != set(baseline) or len(feature_info) != len(baseline):
        raise ValueError('Features/baseline ID mismatch')
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.log_severity_level = 3
    if args.disable_optimization:
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    enc = ort.InferenceSession(str(args.model / 'onnx' / 'encoder_model_quantized.onnx'), opts, providers=['CPUExecutionProvider'])
    dec = ort.InferenceSession(str(args.model / 'onnx' / 'decoder_model_merged_quantized.onnx'), opts, providers=['CPUExecutionProvider'])
    cache_names = [f'present.{i}.{kind}.{kv}' for i in range(4) for kind in ('decoder', 'encoder') for kv in ('key', 'value')]
    outputs = ['logits'] + cache_names
    results = []
    for info in feature_info:
        ident = info['id']
        if pathlib.PurePath(ident).name != ident or not ident:
            raise ValueError('Invalid id')
        feature_path = args.feature_dir / (ident + '.f32')
        if sha(feature_path) != info['features_sha256'] or info['wav_sha256'] != baseline[ident]['wav_sha256']:
            raise ValueError('Feature or audio hash mismatch')
        features = np.fromfile(feature_path, dtype='<f4').reshape(1, 80, 3000)
        started = time.perf_counter()
        hidden = enc.run(['last_hidden_state'], {'input_features': features})[0]
        past = {name.replace('present.', 'past_key_values.'): np.zeros((1, 6, 0, 64), dtype=np.float32) for name in cache_names}
        ids = [50258]
        first_content_top5 = None
        while len(ids) < 448:
            use_cache = len(ids) > 1
            feeds = {'input_ids': np.asarray([[ids[-1]]], dtype=np.int64), 'encoder_hidden_states': hidden,
                     'use_cache_branch': np.asarray([use_cache], dtype=np.bool_), **past}
            values = dec.run(outputs, feeds)
            logits = values[0][0, -1, :].copy()
            # JS 2.17.2 calculates begin_index=3 for encoder/decoder, forced last index=3.
            if len(ids) == 3:
                logits[[220, 50257]] = -np.inf
            for name, value in zip(cache_names, values[1:]):
                key = name.replace('present.', 'past_key_values.')
                if not (use_cache and '.encoder.' in name):
                    past[key] = value
            forced = {1: 50300, 2: 50359, 3: 50363}
            if len(ids) == 4:
                top = np.argsort(logits)[-5:][::-1]
                first_content_top5 = [[int(i), float(logits[i])] for i in top]
            token = forced.get(len(ids))
            if token is None:
                token = int(np.argmax(logits))
            ids.append(token)
            if token == 50257:
                break
        other = baseline[ident]['token_ids']
        mismatch = next((i for i, (x, y) in enumerate(zip(ids, other)) if x != y), None)
        if mismatch is None and len(ids) != len(other):
            mismatch = min(len(ids), len(other))
        results.append({'id': ident, 'wav_sha256': info['wav_sha256'], 'features_sha256': info['features_sha256'],
                        'tokens': len(ids), 'eos': ids[-1] == 50257, 'js_tokens': len(other),
                        'identical_token_ids': ids == other, 'first_mismatch_index': mismatch,
                        'first_content_top5': first_content_top5,
                        'seconds': time.perf_counter() - started, 'token_ids': ids})
        print(f"{ident}: tokens={len(ids)}, eos={ids[-1] == 50257}, identical={ids == other}", flush=True)
    args.output.write_text(json.dumps({'scope': 'same ONNX graphs and supplied local features; independent Python greedy loop',
        'ort_version': ort.__version__, 'threads': 1, 'optimization_disabled': args.disable_optimization,
        'results': results}, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
