# NEX-M7-02 — Device timeline and release gates for conversation quality

Status: **JS-side turn timeline implemented; NO APK built.**
This is a Diagnostic Build plan, not a release candidate, and it claims no latency, Persian, noise, or follow-up improvement.

## 1. What is in place (JS, this branch)

- `latencyTrace.ts`: unchanged public API. Every `markLatency` also mirrors one `LATENCY_MARK` event into the existing bounded sink (`voiceDiagnostics.ts`, 300 events). One event per mark, never per frame, no disk writes. Sink failures cannot reach the voice path.
- `turnTimeline.ts`: built when a trace finishes. Keeps at most 20 turns and at most 32 KiB of export JSON. Each interval is `measured`, `approximate`, or `null` with a named reason. Missing marks are never zero.
- Outcomes wired at real call sites: `success` (playback end), `stt_error` (STT failure), `tts_error` (speech playback failure), `cancelled` (generation changed during upload), `follow_up_idle` (silence ended a continuous session), `incomplete` (default when no playback end was marked).
- Export: Settings → Voice diagnostics has "Copy turn summary" (text) and "Copy turn timeline (JSON)". EcosystemHealth "Export diagnostics" adds a `turn_timeline` field. No adb needed. No transcripts, no audio, no automatic upload.
- `build_sha` is `null` with reason `not_injected_into_js_bundle`. The app does not yet inject a build SHA, so none is reported.

## 2. Clock rules

- All JS intervals use `performance.now()` (the trace clock). No cross-clock subtraction.
- Playback intervals (`first_frame_to_playback_start`, `playback_duration`) are `approximate`: `dac_first_write` is a JS-side mark, not a hardware playback timestamp.
- Native clock (`SystemClock.elapsedRealtimeNanos`) is not bridged on this path. Native intervals stay `null`.

## 3. Event coverage (A–E)

| Event | Content | Status on this branch |
|---|---|---|
| A wake/capture | wake → READY, READY → first PCM, first PCM → speech_started, stop → wav_ready | `null` (`native_not_instrumented_on_js_path`, `wav_ready_not_instrumented`) |
| B handoff | native → Rust → JS handoff | existing `HANDOFF_DISPOSITION` diagnostics; not joined to turn timeline |
| C STT/UI | wav_ready → STT result, STT result → bubble | `stt_request_to_result` and `stt_result_to_user_bubble` measured (request marks, not wav_ready) |
| D LLM/TTS/playback/dispatch | LLM request → first delta / done, TTS request → first PCM, playback start, duration, dispatch | measured or approximate; dispatch `null` (`dispatch_not_joined_to_turn`) |
| E follow-up | playback end → follow-up READY | `null` (`follow_up_ready_not_instrumented`) |

"Code-owned waiting" is always `null` (`not_evidenced`) until a waiting point is actually measured.

## 4. Release gates (definitions only; none has passed)

1. **Word preservation**: word-level comparison of transcript vs. reference on a consented real corpus.
2. **Persian accuracy**: WER/CER on the same corpus, with the same normalization on both sides. ي/ك normalization is not reported as a WER gain.
3. **Noise / near-speech**: fixed clips with and without background speech, same device and settings.
4. **Continuous conversation**: numeric `playback_end → follow-up READY` gap, from device timelines, with ACK not counted as playback end.

Status of each gate: **NOT RUN**. No consented corpus, device run, or real-audio measurement exists in this branch.

## 5. Tests

- `src/brain/platform/__tests__/turnTimeline.test.ts` (11 tests). Before the change, 8 failed and 3 passed. The 3 guards (byte cap, no-text, order invariance) hold on the base code too, so they do not prove the change.
- Covered: success, STT error, TTS error, cancel, follow-up idle, missing-mark null, 20-turn bound, byte cap, no-text export, text/JSON agreement, behavior-order invariance.
- Audio suite: 429/429 (base 418 + 11).

## 6. Not done (blocks any APK)

- Native events A and E (wake, READY, first PCM, speech_started, wav_ready, follow-up READY) are not emitted.
- No build SHA injected into the bundle.
- Export is in-memory (clipboard/diagnostic report). There is no bounded on-device file flush.
- No device run, no 5-minute device protocol, no signed `device-diagnostics` APK. Version stays 3.2.82 / no version bump.

Final status: `NO_APK__VALIDATION_INCOMPLETE`.

## 7. NEX-M7-04 status (instrumentation pass)

- CI statistics (step 10) now print declared/expected/xml/passed/failed/skipped in the notice title and the WakeAudioRearmAuditTest counts in a second notice. The fail-closed checks are unchanged.
- Native capture emits (NativeAudioCapture, emit-only, default no-op): CAPTURE_REQUESTED, AUDIORECORD_CREATE_START/END, AUDIORECORD_INITIALIZED or AUDIORECORD_INIT_ERROR, START_RECORDING_START/END, FIRST_PCM_FRAME (once), SPEECH_STARTED (once), LAST_SPEECH, STOP_REQUESTED, READER_STOPPED, WAV_READY (bytes, duration), CAPTURE_CANCELLED, CAPTURE_ERROR. Attempt ids are sanitized; no PCM or text.
- Not emitted (null, no emit point in this pass): capture_lease acquire/release, local_ack, vad_calibration start/end, follow_up_* events, wake_standby_restored, and source classification (wake, follow-up, manual). Native capture cannot classify its caller.
- dispatch_success is recorded with the wake trace id, not the latency turn id, so it is not linked to a turn (explicit null in the export).
- build_sha is injected from GITHUB_SHA through vite define. CI verifies the SHA is in the bundle. versionCode is not injected into JS (explicit null).
- Track W (word-loss audit) is not done in this pass.
- Status: BLOCKED. The APK conditions in NEX-M7-04 are not met.

## 8. Track W word-preservation audit (NEX-M7-04, closed with limitation)

Path audited: WAV → STT result → normalization → sendHeard/sendMessage → user bubble → history → next follow-up.

- Exactly once: `useVoice.followUp.realPath.test.jsx` "real chat chain" group (wake + 10 follow-ups, assistant failure, TTS failure, 10 wake turns).
- STT failure: no bubble, no history, no commit, no false success, and one `word_lost_stt_error` count (wake and tap/follow-up paths). Counts are numbers only and appear in the timeline export as `word_loss_counters`.
- Full text: ZWNJ, digits, punctuation preserved; only Arabic ي/ك are mapped. Defect not found.
- English joiner chain ("… and" + "tea") sent once. Defect not found.

Known limitations, not changed (decision: keep current behavior):
1. `joinChain` drops a dangling English joiner when nothing follows (asserted in `stt.test.ts`). The word is not sent.
2. Persian "و" is not in the joiner list (`JOINER` in `stt.ts` covers English/Hinglish). Extending it is a post-processing change and needs an A/B on real audio.
