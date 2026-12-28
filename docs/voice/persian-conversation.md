# Persian voice conversation: scope and research

This is an **experimental, foreground-only, explicitly started online session** in the existing app, not proof of a working offline assistant or a tested phone release. From the chat header, start “voice conversation (online)”; speech is recorded and sent to the configured existing Groq/Vertex STT, then the existing brain (including chat history) and TTS handle the turn. The mic reopens only after `sendMessage` and its speech promise finish. Before capture, Android's stop command must acknowledge; a failed command prevents the mic opening. This is half-duplex; it requests WebView echo/noise processing as an ideal constraint, but AEC operation is not verified, and it does **not** implement automatic voice barge-in. Use the existing Stop control during speech to interrupt; the session then returns to listening. Stop the session with its header control, closing chat, or backgrounding the app. It does not persist or add a background/wake service.

A transcription error stops the session instead of retrying indefinitely. A detected no-speech timeout reopens the mic twice without uploading silence, then the third consecutive silent capture stops the foreground session. The counter resets after detected speech. Normally that is roughly 24 seconds of silence plus reopening overhead; if the analyser never reports a result, the 30-second ceiling discards each capture and bounds the three attempts instead. A broken analyser could therefore keep the mic open for up to roughly 90 seconds before stopping, unless the user stops or backgrounds the session. No speech is uploaded on the detected no-speech path. Stopping attempts to abort an in-flight STT upload and drops its late result; already-sent data cannot be recalled, and the Vertex token exchange may still finish. During a voice-originated brain turn, stopping also signals its existing cancellation controller; already-started device/remote actions cannot necessarily be undone. Existing Groq/Vertex privacy and credential configuration remain in force. Do not infer 100% rejection of room/echo sounds: the existing RMS endpoint detector can make errors. Persian greetings such as «سلام» are allowed in the session instead of the existing command-mode hallucination filter. That also means noise wrongly detected as speech may reach the online recognizer.

Existing STT is utterance/final only; there is no implemented partial STT result, streaming LLM-to-TTS response, or offline STT in the main app. The existing Kotlin TTS splits long text into segments, can use a built-in Persian engine if a separately prepared build includes it, otherwise uses Android system TTS. Voice availability, naturalness, offline behavior, latency and memory depend on device/build and have not been verified here. A local Whisper JNI engine remains in `audio-lab`, not integrated into the app: its Persian host pilot is poor and ARM64 Android is not yet demonstrated. The app has no verified local Android LLM fallback. No new engine, voice model, or third-party source was copied or bundled in this change.

## Requested projects checked before implementation

The following are source/README assessments, not claims that their features work on a Redmi. Revisions pin the reviewed repository state; licenses of code, individual weights, phonemizers and compiled dependencies are separate questions.

| Project | Inspection and decision |
|---|---|
| [mydsoftware/persian-voice-assistant](https://github.com/mydsoftware/persian-voice-assistant/tree/463aa643db1c5eb73bc759d7570b46782431ff93) | Kotlin, SDK 35/JDK 17. Android SpeechRecognizer requests partial/final results and fa-IR; Android TTS and online LLM are described. API returned no recognized license and no LICENSE at root. No code copied. |
| [pouyade/AITexty](https://github.com/pouyade/AITexty/tree/959fb0c2684cd887320268f78264a47baf71a70d) | MIT project; README describes Sherpa/Piper Persian voices with separate third-party licenses. Current repository's tree/build differs from portions of its README; no assumptions about the advertised native/model artifacts. No code or model copied. |
| [mallahyari/tiny-ava](https://github.com/mallahyari/tiny-ava/tree/188fd27c7df8a3672f06ccc172885916256b87e6) | Apache-2.0 code; README states CC BY 4.0 model weights and separate G2P licensing. Kotlin/SDK 36, min 26, ONNX Runtime Android 1.20; ARVO already has 1.22 via a different path. Runtime/voice/model hashes, bundled third-party notices, ARM64 behavior and subjective quality require independent verification before any integration. No files copied. |
| [Aliakbawr/persian-voice-assistant](https://github.com/Aliakbawr/persian-voice-assistant/tree/c805e6e7b3c024a9ef8a4657786f84de689a2d77) | MIT Python/Linux pipeline: Silero VAD, Vosk, Gemma 2 9B and Piper, not a drop-in Android Kotlin/JNI stack. Model licenses and 8 GB device feasibility remain separate. No code or weights copied. |
| [EhsanShahbazii/Hamdam-AI-Voice-APK](https://github.com/EhsanShahbazii/Hamdam-AI-Voice-APK/tree/03fbc0730cb38e94c854246b27edf58e02ab612d) | Kotlin/Compose, SDK 36, online Whisper/chat/TTS. README claims MIT, but no root LICENSE was returned by the repository API; permission is not treated as established. No code copied. |

Choice: build on **ARVO's existing** mic, endpointing, cloud STT, brain/history and Android TTS interfaces rather than importing an unverified application or mixing native runtimes. ARVO's pre-existing optional Sherpa/Piper build fetch remains unchanged; its third-party licensing/converted-model provenance must be audited separately. The new CI job runs source checks only; it does not build or publish an APK. The existing voice is not removed from the project.

## Verification still needed

Automated JS tests are mocks: they cover 20 controller turns, delayed speech, no-speech/error, late result after stop, foreground transitions and player-stop failure, not real voice. The real Android acceptance matrix remains open: Persian STT and TTS quality, microphone/echo in a room, 20 real turns, interrupt, network loss/reconnect, offline operation, ARM64 native memory/latency, crash/ANR, and physical Redmi 13X. The previous lab CI and x86 results are not tests of this app's voice conversation. Debug APKs use a CI debug certificate; check signature/update compatibility and back up data before installation, never uninstall an existing app automatically.


An additional licensing warning for the pre-existing optional voice: the [Piper licensing guide](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/COMMERCIAL_USE.md) says some `ganji_adabi` versions derive through Amir from Lessac, whose recordings have non-commercial restrictions; the voice name alone does not identify a retrained version. The existing SHA-pinned, int8-converted sherpa archive has not been shown to correspond to a permissible retrained version. The source dataset's CC0 statement alone is therefore insufficient to conclude the complete voice lineage is unrestricted. This is not a legal determination, and we have not changed the existing optional voice build script or removed it. Until lineage and notices are established, the experimental system-voice APK workflow explicitly omits that model. This is a real capability difference, not an equivalent replacement for the existing built-in-voice APK. Existing workflows/scripts and optional integration are preserved. The build requires an independently installed Android Persian system TTS voice and its availability is unverified.


## Provenance and candidate (metadata, not an integration)

The existing model card says [ganji_adabi](https://huggingface.co/rhasspy/piper-voices/blob/main/fa/fa_IR/ganji_adabi/medium/MODEL_CARD) was fine-tuned from ganji and the original dataset is CC0; the [upstream licensing guide](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/COMMERCIAL_USE.md) warns about older Lessac ancestry and uncertainty. This does not establish the exact int8 archive's lineage or settle legal questions. `scripts/fetch-tts-fa.mjs` pins the fetched files but hash integrity is not provenance or redistribution permission.

[tiny-ava](https://github.com/mallahyari/tiny-ava/tree/188fd27c7df8a3672f06ccc172885916256b87e6) is a candidate only: source Apache-2.0; its [model card](https://huggingface.co/mehdi-hf/tiny-ava) claims CC BY 4.0 with attribution for v2 weights and MIT for a separate G2P, and identifies model ONNX SHA-256 `ee49d4f51882cd7acbcd28ce7ace570e47897018d03db410b6b883bcc818bed2`. We did not download or independently hash these files, verify full dataset/converted weights/runtime notices, compare output or integrate it. The candidate's Android ONNX Runtime 1.20 vs this app's 1.22 needs compatibility testing. No quality comparison can be inferred from metadata.

## Physical-device acceptance protocol (not yet executed)

1. Obtain the experimental system-TTS APK and SHA from the CI artifact only after a successful build; verify `sha256sum` locally. This is a **debug**, ARM64-only candidate missing the optional built-in Persian voice; do not treat it as a release or equivalent replacement. Verify a compatible, working Persian system TTS is installed in Android settings. No API key is included; configure the existing provider on-device without sharing it.
2. Back up the installed app's data first. Check existing signing certificate before attempting `adb install -r ARVO-experimental-system-tts-arm64.apk`; CI's ephemeral debug signature is unlikely to match an existing release or earlier CI build. If installation rejects an update, **stop**: do not uninstall, clear app data, or replace a production installation without a deliberate backed-up decision. Confirm `adb shell getprop ro.product.cpu.abilist` and `adb shell dumpsys package com.arvo.app` on the actual Redmi. Grant mic OS and WebView permissions only when prompted; if missing, record UI/error rather than changing permissions blindly.
3. In a quiet room explicitly start the online voice session. Run 20 real turns with written reference and raw transcript (do not include secrets): 1 سلام؛ 2 خوبی؟؛ 3 ساعت چنده؟؛ 4 امروز چند شنبه است؟؛ 5 یک داستان کوتاه بگو؛ 6 ادامه بده؛ 7 منظورم داستان قبلی بود؛ 8 دمای هوا چنده؟؛ 9 پنج به اضافه هفت چند می‌شود؟؛ 10 حالا نتیجه را دو برابر کن؛ 11 نام ماه‌های بهار را بگو؛ 12 یک جمله با کتاب بساز؛ 13 «می‌خواهم کتاب را بخوانم»؛ 14 «کیف کوچک کجاست»؛ 15 «قیمت ۱۲۵ هزار تومان است»؛ 16 «فایل PDF را با API باز کن»؛ 17 یک جمله بلند با مکث میانی؛ 18 آهسته صحبت کن؛ 19 دوباره خلاصه کن؛ 20 خداحافظ. For external actions, use only safe/read-only requests and confirm permissions manually. Log STT text, reply, audible TTS completeness/pronunciation, start/end latency and whether next listen begins **after** playback. Compute WER/CER against independently listened references; normalization choices (ی/ک, ZWNJ, digits) must be recorded, not hidden.
4. Ten additional safe command checks: «ساعت چنده»، «تاریخ امروز»، «هوا چطوره»، «دو به علاوه سه»، «یک تایمر پیشنهاد بده»، «جمله قبل را خلاصه کن»، «سه رنگ نام ببر»، «سلام به انگلیسی چی میشه»، «ده تا بشمار»، «متن کوتاه بخوان». Record recognized intent, response, actual action/confirmation and errors. Do not enable privileged actions for evaluation.
5. Independently test mic permission denied/allowed, STT alone, system TTS alone (Persian/English/numbers and long segmented text), 8 s silence, long pause, noise/echo, Bluetooth/headphones, volume, background/return, explicit session stop during mic, upload, model thinking and playback, and ordinary STOP during speech. During playback try speaking: **automatic barge-in is not implemented**. Verify the mic stays closed and note any self-transcription. Toggle internet during STT and LLM, reconnect and restart manually; do not assume already uploaded audio is recalled. Test airplane mode independently for system TTS vs STT/LLM; no offline conversation is claimed.
6. Record device model, Android/WebView/TTS versions, actual ABI, network, selected providers (not keys), results and timestamps, crash/ANR log and PSS before/peak/after (for example `adb shell dumpsys meminfo com.arvo.app` at reproducible stages; sampled PSS is not a true peak). Run `adb logcat` only after consent, redact messages, tokens and personal data; retain raw locally and share sanitized excerpts. One physical run cannot establish absence of leaks, crashes or ANRs generally.

Acceptance requires 20 completed real turns, ten command outcomes, understandable Persian speech, safe explicit stop and no unexpected mic reopening/echo in the tested setup, with actual measurements and failures documented. This checklist is a proposal, not completed evidence. Physical ARM64/Redmi execution and user confirmation remain mandatory.


## Phase 2 — companion persona, emotional prosody, turn-taking and thermal guard

Branch `feature/phase2-conversational-guard` (isolated; never merged into `main`). Builds on the existing Android
native STT → Groq SSE → Edge-TTS `fa-IR-DilaraNeural` PCM AudioTrack pipeline without changing the packaging locks
(compileSdk/targetSdk 34, minSdk 24, `extractNativeLibs`, v1/v2 `nex-stable-debug.keystore`).

### Conversational engine (Kotlin, `com.jarvis.phone`)
- `EmotionSignal.kt` — Persian/English lexicon → `EmotionReading(emotion, intensity, brevity)`; negation-aware.
- `ProsodyProfile.kt` — per-emotion SSML `rate`/`pitch`/`volume`, clamped; `PERSIAN_VOICE = fa-IR-DilaraNeural` is
  the only Persian voice and `EdgeTtsWebSocket` refuses any voice outside the allowlist. Neutral keeps `+6%`.
- `ConversationalTurn.kt` — `TurnTakingState` (IDLE/LISTENING/THINKING/SPEAKING/AWAITING, grace window, turn
  ceiling) + `EnergyVad` with a learned room floor and a barge-in echo guard.
- `ConversationalMemoryStore.kt` — Room entity/DAO/DB + `MemoryCompactor` (normalize, relevance+recency select,
  context block). Local only.
- `AndroidThermalMonitor.kt` + `ThermalGuard.kt` — thermal status + battery temp → `ResourcePolicy`.
- `AndroidBargeInMonitor.kt` — `VOICE_COMMUNICATION` AudioRecord, hardware AEC/NS when available, reused buffers,
  one bounded error posture.
- `ConversationalEngine.kt` — orchestrates all of the above off the main thread.
- `CompanionBridge.kt` — pure JSON builders for the `companion` command (JVM-testable).

### Native bridge
`@Command companion` (`PhonePlugin.kt`) exposes `observe | remember | context | state | turn | barge`. Rust side:
`build.rs`, `commands.rs`, `mobile.rs`, `models.rs` (`CompanionRequest`), plus `permissions/autogenerated/commands/
companion.toml`, `permissions/default.toml`, `reference.md`, `schema.json`.

### JS side
- `src/brain/conversation/companion.ts` — mirror of the Kotlin emotion/prosody tables; `companionPromptNote` is empty
  for a plain neutral turn.
- `src/brain/conversation/longTermMemory.ts` — KV-backed `CompanionMemoryStore`, `extractDurableFacts`, budget-bounded
  `memoryContextBlock`.
- `useVoice.js` reads each utterance once (cue + durable facts); `useChatTurns.js` injects the local `COMPANION
  MEMORY` block + cue into a spoken turn's `companionNote`; `turnContext.ts` appends it to the request note.
- `wakeword.ts` stretches its poll interval per thermal tier (`pollDelayMsFor`), probing `companion state` at most
  every 10 s.

### Verification status
- JVM harness: `EmotionProsodyTest` (11), `ConversationalTurnTest` (7), `ThermalGuardTest` (7),
  `ConversationalMemoryTest` (8), `CompanionBridgeTest` (6) — 39 passed; `EdgeTtsProtocolTest` — 10 passed.
- JS: `vitest` companion (15) + voice dry-run suite (201) + turnContext (5) + wakeword (47) green.
- Contract: `node --test scripts/companion-bridge-contract.test.mjs` — 7/7.
- **Still required on a real toolchain/device**: Gradle `:tauri-plugin-phone:testDebugUnitTest` and
  `connectedAndroidTest`; APK build; `aapt dump badging` targetSdk 34; `apksigner verify --verbose` v1+v2; Redmi 13X
  thermal/barge/echo and Persian prosody listening tests.
