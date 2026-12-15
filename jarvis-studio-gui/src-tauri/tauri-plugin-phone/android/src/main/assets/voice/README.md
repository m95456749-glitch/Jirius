# Bundled Dilara wake acknowledgement

`janam.wav` says «جانم؟»: **fa-IR-DilaraNeural**, not Android System TTS,
not eSpeak, not a replacement voice. Mono signed PCM16 at 24000 Hz, 0.514875 s.

Generated with edge-tts 7.4.2 in GitHub Actions run 49595468974
(`.github/workflows/bundle-dilara.yml`). Original decoded WAV SHA-256:
`f7f773e0deffbff54f3f6d7c590895f7dc9fde43fd6b991cc24331376c1bfa68`.
Only leading/trailing silence was trimmed (35 ms lead / 60 ms tail retained);
no pitch, speed, gain or voice conversion was applied. Final asset SHA-256:
`efb4b8369a96ca03154c8a30c3adda5885971866d8705550334e0a3476e6c02a`.

MediaPlayer preloads the file when the foreground wake service starts. Playback
completion, not a guessed timer, unmasks the shared microphone capture. No network
request or TTS engine is used at wake time. Android scheduling/audio routing can
still add latency: this is low-latency, not a zero-millisecond guarantee.
