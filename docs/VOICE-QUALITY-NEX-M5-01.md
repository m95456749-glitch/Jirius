# NEX-M5-01: Conversation quality validation (base fd08c09)

Scope: evidence and minimal fixes for P0-1 (user bubble), P0-2 (Persian STT),
P0-3 (follow-up validation), P1-1 (latency diagnostics), P1-2 (audio source notes).
No provider, TTS, calibration, VAD, protected-constant, or audio-effect default changed.
No version bump, no APK build, no device claim.

## Evidence from the 3.2.82 physical log (as supplied by the user)

| Interval | Value | Owner |
|---|---|---|
| STT duration | 3099 ms | recogniser + upload |
| STT_SUCCESS → COMMAND_DISPATCH_START | ~14 ms | code |
| COMMAND_DISPATCH_START → SUCCESS | ~16241 ms | assistant (model/tools) + TTS playback |
| Wake → dispatch success | ~19.45 s | mixed; not a text-to-screen latency |

`COMMAND_DISPATCH_SUCCESS` resolves only after the assistant reply is spoken: `sendMessage`
resolves after native playback reports completion (`useVoice.js`, comment near `sendMessage`
in the voice hook). So the 16.2 s figure contains audible TTS and must not be read as the
time to show the user's message.

`TURN_COMPLETE_ACK` is not treated as end of speech or as "mic ready". Follow-up readiness is
driven by the playback-complete path (see P0-3).

## P0-1 User bubble: NO DELAY FOUND, no code change

- Path: `useVoice.sendHeard` → `useChatTurns.sendMessage` → `beginChat` (`useChatActivity.begin`).
- `begin` appends the user bubble with `setMessages` before its first `await`, so the bubble is
  committed before the model request and before TTS.
- Existing test `useChatTranscript.ordering.test.jsx` already asserts this with the real
  `begin` and real `sendMessage`: the user bubble is visible while assistant, TTS and history
  persistence are all still pending. It passes on fd08c09 and after the changes.
- Conclusion: the hypothesis "user message waits for assistant/TTS" is not reproduced in code.
  The 16.2 s is not a display delay. No failing-before test was possible because the delay
  does not exist.

## P0-2 Persian STT

Checked (code, not device):

- Model: `whisper-large-v3` (Groq). Language: `whisperLanguageCode(language)` → `fa` or `en`;
  `en` is passed through, never forced to `fa`. Provider and model unchanged.
- Vertex: `speechLanguageTag` → `fa-IR` / `en-US`.
- Native WAV (`pcm16Wav`): RIFF and data sizes filled, format PCM16 mono 16 000 Hz, 16-bit. Header
  is consistent with the guard in `whisperAudioQuality.ts`. No defect.
- Clipping at start/end: capture starts with the pre-roll buffer and stops after the policy's
  trailing silence (`TRAILING_SILENCE_MS` 1500, protected, unchanged).

### Defect fixed: manual Persian turns kept Arabic ي/ك

- `normalizePersianTranscript` (ي→ی, ك→ک) ran only when `continuousRef.current` was true
  (`useVoice.js`). A one-shot tap-to-talk turn therefore showed and sent the recogniser's
  Arabic letters, while continuous mode showed Persian letters.
- Downstream command matching already normalises (`persianCommands.ts`, companion and
  long-term memory), so commands were not broken. The visible bubble and history were.
- Fix: run the same normalisation whenever the language is `fa`. English is untouched.
- Failing-before test: `useVoice.test.jsx` → "sends the Persian letters ی/ک on a one-shot
  tap-to-talk turn…". Before: `expected ['تنظيمات را باز كن'] to equal ['تنظیمات را باز کن']`.
  After: passes. English control test passes before and after.

## P0-3 Follow-up validation (existing real-path tests, 5 consecutive runs)

Audio suite (`vitest.audio.config.mjs`): 417/417 passed in each of 5 consecutive runs
(baseline before the M5 change: 415).

Coverage mapping:

| Requirement | Covering test(s) |
|---|---|
| No capture during TTS playback | `useVoice.test.jsx` "waits for playback stop acknowledgement before opening the mic"; "refuses to open the mic if audio playback cannot be stopped" |
| Follow-up after real playback end, not ACK | `useVoice.followUp.realPath.test.jsx` (sendMessage resolves after playback); `wakeword.turn-contract.test.ts` |
| Idle window from READY, not cut during speech | "speech that starts inside the 5 s window… is not cut"; "does not disarm when speech reaches the five-second boundary" |
| Onset 0 / 100 / 500 ms | "speech at READY + 0 ms / 100 ms / 500 ms (900 ms): clip, STT, one user commit" |
| Long utterance / onset 4.8 s | "speech that starts at READY + 4800 ms (1000 ms) is not cut at the 5 s JS timer" |
| Silence releases lease once, wake standby restored | "silence after READY: one native end, one lease release, no speech cut"; "after a silent standby a fresh wake start takes a new lease and reaches READY" |
| Startup failure and fresh rearm without manual cancel | "startup failure of the follow-up releases the lease exactly once and a fresh start works" |

Limits: the TTS playback boundary and the native engine are mocked (boundary mocks only, as
the rules require). These tests are evidence of the JS state machine, not of the device.

## P1-1 Latency: diagnostics completed, no code-owned wait removed

Stage points now available (`latencyTrace.ts`): `mic_open`, `vad_first_voice`, `vad_endpoint`,
`stop_complete`, `stt_req`, `stt_resp`, **`user_commit` (added)**, `llm_req`, `llm_first_delta`,
`buffer_first_emit`, `tts_connect`, `tts_first_frame`, `tts_turn_end`, `decode_enqueue`,
`dac_first_write`. The `user_commit` point is marked in `useChatActivity.begin` immediately after
the bubble is committed.

Search for code-owned waits on the normal voice dispatch path:

- `useChatTurns.js` 250 ms poll: PC-command path only (waits while another turn is busy). Not on
  the phone voice path.
- `useVoice.freeToListen` 200 ms: only when NEX is already busy and the request will be refused.
- `useVoice.js` 150 ms (wake reply delivery failure retry): error path only.

No proven code-owned waiting exists on the 16.2 s dispatch path. The time is network/model and
TTS playback. Per the brief, nothing was removed.

Not measured here (no device): playback start and playback end are not separate latency points
yet. Adding them needs a native-side event, which is outside this change.

Time table (from the physical log, network vs code split):

| Segment | Time | Split |
|---|---|---|
| STT duration | 3099 ms | network/recogniser |
| STT_SUCCESS → dispatch start | ~14 ms | code |
| Dispatch start → success | ~16241 ms | model/tools + TTS playback (not separable from this log) |

## P1-2 Noise and near-speaker: documented, no default change

Audio sources in the code:

| Component | Source | Effects attached |
|---|---|---|
| Command capture (`NativeAudioCapture.kt`) | `VOICE_RECOGNITION` | none attached in this file |
| Wake (`WakeWordManager.kt`) | `VOICE_RECOGNITION` | AGC, NS, AEC if available |
| Barge-in monitor (`AndroidBargeInMonitor.kt`) | `VOICE_COMMUNICATION` | AEC, NS if available |

Availability of AEC/NS/AGC is device-dependent (`isAvailable()`). This change does not claim noise
removal or near-speaker separation: a single microphone has no beamforming. Any change of the
command-capture source or effects is a production audio-default change and needs approval
(see decisions below). No prototype was built.

## Calibration tests (unchanged, still red by design)

Four known characterization tests remain in the visibility step, not in the gate:

- `NativeCalibrationMatrixTest.continuousSpeechFromFirstSampleIsClipped`
- `NativeCalibrationMatrixTest.continuousSpeechWithOneQuietGapIsClipped`
- `NativeCalibrationMatrixTest.continuousSpeechWithTwoQuietGapsIsClipped`
- `NativeFollowUpLifecycleTest.followUpSpeechAfterTtsEndIsClippedWithOnsetAt0_100_500ms`

Root cause would need a calibration/VAD decision (protected constants). Not changed.

## Classification

- **Fixed (test-first):** P0-2 manual Persian normalisation.
- **Reviewed, no change needed:** P0-1 user bubble timing; P0-3 follow-up coverage; P1-1 code-owned waits.
- **Diagnostic only:** `user_commit` latency point.
- **Needs approval before any change:** command-capture audio source or AEC/NS/AGC defaults;
  provider or model change; sentence-by-sentence TTS playback (benchmark and plan needed first);
  any change to `PcmSpeechPlayer` or TTS protection; calibration/VAD constants.
- **Device validation required (not claimed):** battery, memory, temperature, background longevity,
  and any perceived latency improvement.

## Decisions requested

1. Whether to evaluate `VOICE_COMMUNICATION` or effect changes for command capture behind a default-off flag, with a device test plan.
2. Whether to prototype sentence-by-sentence TTS as a separate benchmark (no production code yet).
3. Calibration decision for the four characterization tests.
