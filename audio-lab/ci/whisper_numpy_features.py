#!/usr/bin/env python3
"""Compute Whisper 16 kHz log-Mel features independently using NumPy.

A numerical cross-check, not a reference implementation or listening test.
Outputs may reveal speech features; keep them with ignored local audio.
"""
import argparse
import hashlib
import json
import pathlib
import wave
import numpy as np


def digest(data):
    return hashlib.sha256(data).hexdigest()


def log_mel(audio):
    if audio.ndim != 1 or not np.isfinite(audio).all() or not audio.size:
        raise ValueError('Expected finite mono samples')
    # Whisper: 30 s waveform, periodic Hann, centered reflect padding, 400 FFT,
    # 160 hop, power, 80 Slaney-area filters, log10, range compression.
    x = np.zeros(480000, dtype=np.float32)
    n = min(len(x), len(audio))
    x[:n] = audio[:n]
    x = np.pad(x.astype(np.float64), (200, 200), mode='reflect')
    frames = np.lib.stride_tricks.sliding_window_view(x, 400)[::160][:3000]
    window = np.hanning(401)[:-1]
    power = np.abs(np.fft.rfft(frames * window, axis=1)) ** 2
    mel_max = 15 + 27 * np.log(8000 / 1000) / np.log(6.4)
    m = np.linspace(0, mel_max, 82)
    hz = np.where(m >= 15, 1000 * np.exp((m - 15) * np.log(6.4) / 27), (200 / 3) * m)
    freq = np.linspace(0, 8000, 201)
    left = (freq[None, :] - hz[:-2, None]) / (hz[1:-1, None] - hz[:-2, None])
    right = (hz[2:, None] - freq[None, :]) / (hz[2:, None] - hz[1:-1, None])
    filters = np.maximum(0, np.minimum(left, right)) * (2 / (hz[2:] - hz[:-2]))[:, None]
    mel = np.maximum(filters @ power.T, 1e-10).astype(np.float32)
    log = np.log10(mel).astype(np.float32)
    return ((np.maximum(log, np.max(log) - 8) + 4) / 4).astype('<f4')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('manifest', type=pathlib.Path)
    p.add_argument('js_features', type=pathlib.Path)
    p.add_argument('output', type=pathlib.Path)
    args = p.parse_args()
    rows = json.loads(args.manifest.read_text(encoding='utf-8'))
    known = {r['id']: r for r in json.loads((args.js_features / 'features.json').read_text())}
    if not rows or len(rows) != len(known) or {r['id'] for r in rows} != set(known):
        raise ValueError('Manifest/feature IDs differ or are duplicated')
    args.output.mkdir(parents=True, exist_ok=True)
    info = []
    for row in rows:
        ident = row['id']
        if not ident or pathlib.PurePath(ident).name != ident:
            raise ValueError('Invalid ID')
        wav = (args.manifest.parent / row['wav']).resolve()
        raw = wav.read_bytes()
        if digest(raw) != known[ident]['wav_sha256']:
            raise ValueError('Unexpected WAV')
        with wave.open(str(wav), 'rb') as w:
            if (w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getcomptype()) != (1, 2, 16000, 'NONE'):
                raise ValueError('Expected PCM16 mono 16 kHz')
            n = w.getnframes()
            pcm = w.readframes(n)
            if len(pcm) != n * 2 or not n:
                raise ValueError('Truncated or empty WAV')
        audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        features = log_mel(audio)
        js_path = args.js_features / (ident + '.f32')
        if digest(js_path.read_bytes()) != known[ident]['features_sha256']:
            raise ValueError('JS feature hash mismatch')
        js = np.fromfile(js_path, dtype='<f4').reshape(80, 3000)
        diff = np.abs(features - js)
        data = features.tobytes()
        (args.output / (ident + '.f32')).write_bytes(data)
        info.append({'id': ident, 'wav_sha256': digest(raw), 'features_sha256': digest(data),
                     'shape': [1, 80, 3000], 'samples': n,
                     'js_max_abs_diff': float(diff.max()), 'js_mean_abs_diff': float(diff.mean())})
        print(f"{ident}: feature max_abs={diff.max():.9g}, mean_abs={diff.mean():.9g}")
    (args.output / 'features.json').write_text(json.dumps(info, indent=2) + '\n')


if __name__ == '__main__':
    main()
