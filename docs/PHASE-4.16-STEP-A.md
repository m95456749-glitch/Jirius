# Phase 4.16 — Step A (instrumentation and guarded provider routing)

This change is Step A only. It does not build or release an APK. Android Native remains the fail-closed default. Groq/Google STT are opt-in and additionally require their existing secure credentials and separate audio consent. Vosk is selectable only in a build explicitly compiled with `VITE_VOSK_OFFLINE=1`; the ordinary build keeps it unavailable. Selection is a local non-secret preference and stores no keys.

If an experimental provider throws, times out, or returns an empty transcript, the just-captured recording is already stopped and released before Android Native is attempted with that same recording. No second microphone capture is opened. If Native is unavailable, fails, or returns empty, the turn is stopped with a warning; it does not send an empty message or loop. Wake/native-wake handoffs remain on the existing Native path. Android Native may use online Google services; its separate consent controls remain in force.

## Latency trace

`latencyTrace` keeps one volatile trace in memory and emits only timestamps/deltas and stage availability. It does not persist data and accepts no transcript/audio payload. The 14 event names are `mic_open`, `vad_first_voice`, `vad_endpoint`, `stop_complete`, `stt_req`, `stt_resp`, `llm_req`, `llm_first_delta`, `buffer_first_emit`, `tts_connect`, `tts_first_frame`, `tts_turn_end`, `decode_enqueue`, and `dac_first_write`.

The Android playback bridge exposes speaking-state polling, not the actual `AudioTrack.write` edge. Accordingly `dac_first_write` is a lower-precision first-speaking observation; it is not claimed to be a hardware-timestamp measurement. Internal platform stages unavailable through the bridge are reported unavailable rather than inferred. Trace output is diagnostic only.

## Required validation

Run from `jarvis-studio-gui`: `npm run typecheck`, `npm run test:audio`, and `npm run test:voice-dryrun`. Python checks live under `scripts/` and `audio-lab/ci/`; use the repository's full Python test environment/dependency lock. No APK/build/version/signing/release action is part of Step A.
