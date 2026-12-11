#!/usr/bin/env python3
"""Smoke test of the fetched built-in Persian voice, with the same sherpa-onnx version the APK
links (1.13.8): it loads, speaks sentences of the assistant at a sane length and loudness, and
proves the pruned espeak-ng-data reads Persian rather than silence.

Run after scripts/fetch-tts-fa.mjs:
    pip install sherpa-onnx==1.13.8 numpy
    python3 scripts/tts-smoke.py
"""
import os
import sys
import time

VOICE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..",
    "jarvis-studio-gui",
    "src-tauri",
    "tauri-plugin-phone",
    "android",
    "src",
    "embedded",
    "assets",
    "tts-fa",
)

if not os.path.exists(os.path.join(VOICE, "model.onnx")):
    print(f"✗ no fetched voice in {VOICE} — run: node scripts/fetch-tts-fa.mjs")
    sys.exit(1)

import numpy as np  # noqa: E402
import sherpa_onnx  # noqa: E402

cfg = sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(
        vits=sherpa_onnx.OfflineTtsVitsModelConfig(
            model=f"{VOICE}/model.onnx",
            tokens=f"{VOICE}/tokens.txt",
            data_dir=f"{VOICE}/espeak-ng-data",
        ),
        num_threads=2,
    )
)
tts = sherpa_onnx.OfflineTts(cfg)

# (text, shortest sensible seconds, longest sensible seconds)
CASES = [
    ("دلار آزاد الان دویست و شصت و هشت هزار و سیصد تومان؛ امروز دو دهم درصد بالا رفته.", 4.0, 9.0),
    ("ثبت کنم؟", 0.3, 2.0),
]

ok = True
for text, low, high in CASES:
    started = time.time()
    audio = tts.generate(text, sid=0, speed=1.0)
    samples = np.array(audio.samples, dtype="float32")
    duration = len(samples) / audio.sample_rate
    rms = float(np.sqrt((samples**2).mean()))
    good = audio.sample_rate == 22050 and low <= duration <= high and rms > 0.02
    ok = ok and good
    print(
        f"{'✓' if good else '✗'} {duration:.2f}s rms {rms:.3f} "
        f"in {time.time() - started:.2f}s: {text[:40]}"
    )

print("TTS SMOKE OK" if ok else "TTS SMOKE FAILED")
sys.exit(0 if ok else 1)
