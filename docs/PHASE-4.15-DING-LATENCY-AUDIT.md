# Phase 4.15 — Ding & first-audio audit (3.2.61)

## Google Ding finding / safe decision

The Android app has two microphone routes in this checkout. The default `MicRecorder` route calls `navigator.mediaDevices.getUserMedia()` and records with `MediaRecorder` (`src/brain/platform/stt.ts`); it does **not** instantiate `webkitSpeechRecognition`. The optional Android-native STT route invokes `plugin:phone|native_speech`, which creates Android `SpeechRecognizer` (`src/brain/platform/nativeSpeech.ts` and `NativeSpeechSession.kt`). Consequently, the claim that every observed Ding comes from Web Speech is not supported by the source: which route produces a sound depends on the selected STT service and Android/HyperOS implementation.

No Redmi 13X / HyperOS device was available in this execution, so the emitting service was not empirically isolated and no device-level claim is made. Neither browser capture nor the system recognizer exposes a supported callback that authorizes replacing/suppressing an OEM/provider capture tone. Playing a 150 ms WebAudio tone cannot safely synchronize with microphone readiness, and would only overlay rather than replace a system tone. Decision: preserve the existing system behavior; do not alter global volume, audio focus, DND, or protected Kotlin audio/session code. To conclusively identify the emitter, capture the same action on the target device once with default MediaRecorder STT and once with explicitly selected Android Native STT, record route/service and firmware, and compare the audio. Only an app-owned, supported route that provides an explicit ready signal could safely trigger an optional Nex cue.

## TTFA change and measurement status

Existing input completion, Whisper/Native STT and model request remain on their existing path. Edge TTS socket prewarm already starts at endpointing in `useVoice.js`, in parallel with transcription. First response streaming now releases a first-only six-word fragment (or up to eight words to avoid ending exactly after a comma) at whitespace; commas are retained as text and later chunks still use the existing sentence/punctuation rules. Buffer tests and the full audio/webspeech pipeline test verify ordered fragments and no loss/duplication in this path.

This is a code-path latency optimization, not a measured millisecond reduction: no physical-device request/response trace or eight-point TTFA telemetry was available in this environment. The source exposes user-turn timestamps (`heardAt`, `transcribedAt`) but does not yet provide comparable first-token, TTS first-byte, PCM enqueue, or DAC-start event timestamps in this frontend path. Do not claim quantified latency improvement until those events are instrumented and recorded on device.

## Guardrails

No Kotlin files were edited. Package ID and stable signing configuration remain unchanged. Version/config/CI checks target 3.2.61 / 3020092.
