# NEX-M6-01: latency, Persian STT, follow-up and noise: what was measured and what was not

Status: **MEASUREMENT_READY__NO_PROVEN_PRODUCT_IMPROVEMENT** for latency.
Persian STT: **PRE_EVALUATION_HARNESS_READY** (no consented real clips available).
Follow-up and noise: plan only (no on-device data, no behaviour change).

This is not a release candidate. Nothing here is verified on a physical device.
No network, model or TTS latency was measured: the sandbox has no access to Groq, Edge TTS or a phone.

## A. Latency: diagnostics and the code-owned split

### A.1 Trace points (per spoken turn, `latencyTrace.ts`)

| Point | Where it is marked | Status |
|---|---|---|
| `stt_req` / `stt_resp` | `nativeSpeech.ts`, `stt.ts`, `useVoice.js` | existing |
| `user_commit` | `useChatActivity.js` | added in NEX-M5-01 |
| `llm_req` | `useChatTurns.js` before the model call | existing |
| `llm_first_delta` | `useChatTurns.js` on streamed deltas | existing (streaming route only) |
| `llm_done` | `useChatTurns.js` after the model call settles | **added (NEX-M6-01)** |
| `tts_connect` / `tts_first_frame` / `tts_turn_end` / `decode_enqueue` / `buffer_first_emit` | `webspeech.ts` | existing |
| `dac_first_write` | `useChatTurns.js` on first audio | existing (native status-poll proxy, not the AudioTrack write edge) |
| `playback_end` | `useChatTurns.js`, after the spoken turn's speech promise settles | **added (NEX-M6-01)** |

Behaviour change: the trace used to close at first audio. It now closes at `playback_end` (in a `finally`, so
errors also close it). Only the timing of one `console.info` line moved. No playback, TTS or timing logic changed.
The log line still contains stage names and millisecond offsets only, never transcript text or audio.

### A.2 Points that are not on the per-turn trace, and why

- **Dispatch end (`COMMAND_DISPATCH_SUCCESS`).** It is emitted in `wakeword.ts` after `onCommand` resolves.
  `onCommand` awaits `sendHeard`, which returns `sendMessage(text)`, and `sendMessage` resolves only after
  native playback has completed (`useVoice.js`, comment near `sendMessage resolves only after native playback…`).
  So the dispatch interval covers the whole turn: model, TTS, playback and the handoff. It is **not**
  the time to show the user's bubble. The comment near `reportDelivery(commandDelivered)` says delivery
  "settles at chat acceptance, not assistant TTS completion", which the code does not do. This mismatch is recorded
  here and was **not** changed: it sits on the wake handoff and delivery-ownership path, which is protected.
- **Follow-up READY.** The existing `voiceDiagnostics` stages (`LISTEN_READY`, `CAPTURE_START`) carry timestamps.
  Gap = `LISTEN_READY` minus the `playback_end` value from the trace. Only a device log can give this number.

### A.3 Fixed waits inventory (every `setTimeout` on or near the reply path)

| Location | Wait | Path | Decision |
|---|---|---|---|
| `useChatTurns.js` (PC command queue) | 250 ms poll while busy, up to `PC_COMMAND_WAIT_MS` | PC-originated commands only | not removed: not on the spoken-reply path, and it is a bounded poll that is not added here |
| `useVoice.js` `freeToListen` | 200 ms, only if busy | wake/assistant button while busy | not removed: it is the busy-refusal path |
| `useVoice.js` (wake delivery error) | 150 ms before retry | error path | not removed: error path, protected handoff |
| `useVoice.js` (deliver not ready) | 150 ms retry | wake command before the handler is ready | not removed: start-up path |
| `webspeech.ts` safety timer | `min(45 s, 2.5 s + 70 ms × chars)` | browser preview fallback | not removed: safety timer for the browser path |

No wait was proven to add delay on a successful spoken turn, so none was removed. The brief requires
a failing-before test for any removal; none was possible without a proven cause.

### A.4 Before / after table

No timing numbers are reported, because none were measured. The sandbox cannot reach the network providers or a
device, and mock timings would not represent product latency.

| Interval | Before | After (diagnostic present) | Network / model / TTS | Code-owned |
|---|---|---|---|---|
| STT result → user bubble commit | not measured | `stt_resp` → `user_commit` | network: STT | to be measured on device |
| user commit → first assistant text | not measured | `user_commit` → `llm_first_delta` | model | to be measured |
| assistant completion → TTS request | not measured | `llm_done` → `tts_connect` | TTS connect | to be measured |
| TTS request → first frame | not measured | `tts_connect` → `tts_first_frame` | TTS | to be measured |
| first frame → playback start | not measured | `tts_first_frame` → `dac_first_write` | device | to be measured |
| playback start → end | not measured | `dac_first_write` → `playback_end` | audio | to be measured |
| playback end → follow-up READY | not measured | `playback_end` vs `LISTEN_READY` (diagnostic log) | none | to be measured |

The "after" column is the diagnostic that will produce the numbers on device. It is not an improvement.

### A.5 Device measurement procedure (required before any latency claim)

1. Install a debug build of the **current** commit on one Android device. Do not sideload any APK from this document.
2. Run 20 spoken turns in Persian and 5 in English, with the same phrasing. Note the network type.
3. Collect the `[NEX: latency]` lines and the `voiceDiagnostics` log for the same turns (turn IDs match).
4. Report median and p90 for each interval above. Mark each interval as network/model/TTS or code-owned.

## B. Code changes considered for latency

- **Sentence-by-sentence TTS.** Not implemented. The current path already starts an Edge stream on the first
  streamed delta and finishes it on approval (`prepareEdge` / `approve`), so part of the sentence-level benefit
  exists. Whether more is gained cannot be shown without device numbers. Any prototype would touch
  `PcmSpeechPlayer` or `EdgeTtsWebSocket`, which are protected. **Plan:** benchmark the current path on device
  first. A prototype, if justified, would sit behind a default-off flag, and the approval gate applies.
- **Dispatch end moved earlier.** Rejected for now. It changes the wake handoff, which is protected.

## C. Persian STT accuracy: what was built and what is still missing

### C.1 Pipeline facts (read from the code, not from a device)

| Stage | Fact |
|---|---|
| Capture | Native `AudioCapturePolicy`: 16 000 Hz, mono (`CHANNELS = 1`). Barge-in WAV in the browser path uses the `AudioContext` rate. |
| Container | WAV (`pcmWav`) on the browser path. The native container was not verified. |
| Provider | Groq, model `whisper-large-v3` (`stt.ts`), `response_format: json`, `temperature: 0`. |
| Language | `language = whisperLanguageCode(app language)`: `fa` for Persian, `en` for English. Not hardcoded globally. |
| Prompt | `WHISPER_PROMPT_FA = "سلام نکس، گفتگوی فارسی با املای دقیق."` is sent with Persian turns. It can bias output. It is an A/B candidate, not a fix. |
| Normalization | `normalizePersianTranscript`: ي→ی, ك→ک (NEX-M5-01 P0-2 applies it on all paths). Digits are not normalized in the app. |
| Displayed text | `useVoice.js` normalizes the text before `sendMessage`, so the bubble gets the normalized text (verify on device). |

Clip length, start/end clipping and the raw-vs-display difference on real speech need a device run.

### C.2 Evaluator (`scripts/stt_eval/persian_stt_eval.py`)

- Text-only. It reads a JSON-lines manifest (reference, raw STT text, language, source). It never reads audio.
- Reports CER and WER for raw, y/k-unified, and y/k-plus-digit-unified text.
- Classifies differences: `orthography_yk`, `digit_script`, `zwnj`, `number`, `word_sub`, `word_ins`, `word_del`.
- English is a control.
- Default output has no transcript text. `--show-text` is an explicit opt-in.
- A consented clip must carry a `consent_ref`; without one the run is refused.
- A synthetic-only run returns `PRE_EVALUATION_HARNESS_READY`. It is not an accuracy result.
- 10 unit tests (`scripts/stt_eval/test_persian_stt_eval.py`) run in the contract step of `build-apk.yml`.

### C.3 What is needed for a real Persian accuracy result

- **Clips:** at least 40 Persian clips and 10 English controls, from at least 3 speakers, with quiet and
  background-noise conditions, each 2–8 s.
- **Consent:** a written consent record per speaker for storing and evaluating the clip. The `consent_ref`
  identifies that record. Existing audio on the device must not be used without this consent.
- **References:** each reference transcript is written by one person and checked by a second person.
  Numbers are written in both script and digit forms, and the form used is recorded.
- **Experiment:** raw vs normalized, then provider, model, language or prompt A/B **on the same clips**.
  No change is made without this comparison. y/k normalization is reported as an orthography effect, not as a WER gain.

## D. Follow-up and noise

- No audio source, effect or calibration default was changed.
- Existing facts: `NativeAudioCapture` and `WakeWordManager` use `VOICE_RECOGNITION`; `AndroidBargeInMonitor` uses
  `VOICE_COMMUNICATION`; AGC/NS/AEC are attached in `WakeWordManager` only when `isAvailable()`.
  Availability and effect on Persian speech are unmeasured.
- Follow-up tests that must stay green: no capture during TTS, onset at 0/100/500 ms, long utterance, silence lease
  release, rearm. They are in the existing gate (374 tests, rearm 5/5, verified in CI for this commit).
- **Plan for a later task:** an A/B on device with NS/AGC on and off, with the same consented clips, measuring STT
  error (section C), wake-word hit rate, follow-up capture, manual mic and self-listening during TTS. RMS alone is not
  success. Any default change needs explicit approval.
- Four calibration characterization tests stay visible and red. Their root cause is in calibration/VAD, which is out of scope.

## E. What is not proven

- Latency on a device, network or model time, and the code-owned split (section A.4 is empty by design).
- Persian STT accuracy on real speech. The evaluator is ready; the data is not.
- Noise and near-speaker behaviour. Follow-up on a device.
- Battery, memory, thermal, background behaviour: nothing measured.
