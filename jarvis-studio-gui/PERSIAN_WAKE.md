# Persian background wake

The foreground microphone service now feeds the same 16 kHz PCM chunks to
openWakeWord (Hey Jarvis) and a Vosk constrained Persian decoder. It accepts
نکس بیدار شو / نکس فعال شو / سلام نکس / نکس, including the نیکس acoustic spelling.
Nex/Neks transcripts are accepted too. This is acoustic decoding, not just a
post-transcription regex. The decoder uses partial hypotheses for responsiveness;
a bare name can therefore fire before the rest of an address is spoken. Both
engines enter the existing local chime, pre-roll and command capture path. The
700 ms endpoint and Edge/Delara pipeline are unchanged.

## Build

Run `python3 scripts/prepare-persian-wake.py` from the repository root before a
manual Android build. Android workflows do this automatically. Only the official
small-fa-0.42 ZIP with the pinned SHA-256 is accepted; the unverified laboratory
mirror is not shipped. Generated ~96 MiB assets and extracted private model files
are not Git source. Runtime dependencies are pinned Vosk Android 0.3.75 and JNA
5.18.1. Model source/license: https://alphacephei.com/vosk/models (Apache-2.0).
The archive's README is retained. No microphone audio is uploaded by this decoder.

The model is copied to no-backup private storage once, with a completion marker,
then loaded on the inference coroutine, never on the UI thread. Shutdown closes
it on that same coroutine, after inference exits. During command capture it does
not decode additional audio; during TTS the existing service pause releases it.
If model loading/native linking fails, the English listener remains available and
the Android log explicitly records that Persian wake is unavailable.

## Permissions

CAMERA is requested on the UI thread for flashlight commands; denial returns a
structured failure. FLASHLIGHT and optional flash hardware are declared.
WRITE_SETTINGS remains a user-granted special setting, not a runtime permission.
Launching apps uses launcher package visibility queries, not QUERY_ALL_PACKAGES.
Screen lock requires the user-enabled accessibility service; there is no hidden
Device Admin enrollment or keyguard bypass. DirectActions catches permission and
platform exceptions rather than crashing the process.

## Validation boundaries

Phrase/command extraction, manifest contracts, archive verification/path safety
and pure Kotlin tests run without a phone. They do not establish acoustic recall,
false-positive rates, background-launch permission, or Redmi thermal safety.
Vosk adds continuous local decoding work; measure battery/temperature and wake
accuracy on the Redmi 13X before calling this production-ready. Native Android
builds require Gradle, Android SDK and Maven access; full JS tests require the
Rust wasm32 target and crate downloads. The complete-suite source workflow and
Android build workflow retain their logs and actual test outcomes.

## Nex-only UX revision

The live listener no longer runs openWakeWord/Hey Jarvis. Only the Persian Vosk
keyword decoder runs on the existing 80 ms microphone chunks. The accepted Nex
addresses include Hey Nex (acoustically هی/های نکس), Nex/Neks, نکس, سلام نکس and
نکس بیدار شو. The old English ONNX files remain inert compatibility assets for
legacy APK-content checks; they are NOT loaded or inferred by WakeWordManager.
Sensitivity now adjusts the number of stable partial hypotheses required (1–3).

A preloaded 0.515-second **Dilara** «جانم؟» WAV plays on detection without
network startup. The genuine fa-IR-DilaraNeural export and SHA-256 provenance are
in assets/voice/README.md. Playback completion unmasks capture; acknowledgement
frames do not enter ASR or consume the user's listening budget. The microphone
stays open (no recorder handoff). Overlapping user speech during acknowledgement
is masked too: start speaking after the cue.
Spoken commands now end at 700 ms silence (720 ms at 80 ms chunk resolution),
without the previous 5.5-second minimum. No-speech remains bounded at 5.5 seconds,
and the existing 15-second command cap is unchanged. VOICE_RECOGNITION requests
optional device NS/AGC; actual support and medium-distance accuracy require phone tests.
Android System TTS initialization and playback are disabled, not used as fallback.

A native wake may surface the Activity over keyguard with setShowWhenLocked /
setTurnScreenOn and legacy flags, without dismissing secure keyguard. FLAG_SECURE
prevents screenshots of that window. Android/OEM background activity restrictions
still apply; the existing pending-wake notification is the user-tap fallback.
The microphone foreground service must first be enabled while the app is visible;
force-stop, revoked permission, and OEM battery restrictions cannot be bypassed.

Phone home now has a one-tap pulsing live-call orb and visible provisional Persian
transcripts. Motion uses CSS transforms, pauses under covered UI and honors reduced
motion. Groq whisper-large-v3 uses bounded HTTP snapshots (at most 3 per turn,
no more often than every 2 seconds, one request in flight), **not true WebSocket
streaming STT**. Only consented Groq calls receive previews; local Vosk never uploads
and Vertex retains final-only STT. Provisional text never triggers actions or model
replies; endpoint transcription is authoritative. STOP/background/consent changes
cancel previews and discard late results. Edge response streaming still uses the
existing bounded sentence/AudioTrack pipeline and the mic reopens after playback.
Preview requests incur extra provider use; no zero-cost/zero-latency claim is made.

Adaptive launcher foregrounds are now vector resources within the 66dp safe circle,
with a minimal N mark, monochrome Android 13 variant and 4x-rasterized legacy fallbacks
through xxxhdpi. Geometry comes from docs/assets/nex-launcher.svg, not the old blurred
bitmap. No new runtime GPU or background polling loop is introduced.

Comma clauses now stay in one synthesis request. For Edge sentences containing
commas, a streaming PCM16 limiter caps near-digital silence at 150 ms across
MP3-decoder callbacks; voiced frames and shorter pauses are preserved. Network
stalls cannot be reduced to a guaranteed duration by this limiter.

Open-Meteo named-city lookup (including Iranian cities) uses its free geocoding
and forecast endpoints without changing the user's pinned location. The new
search_wikipedia tool returns bounded Persian encyclopedia excerpts with source
URLs; no API key is needed, and results remain untrusted source data. Network
outages and absent/malformed results return failures rather than invented facts.

The existing timed microphone-service CPU lease is still necessary during
screen-off local inference. A lightweight adaptive-RMS gate now skips Vosk inference in quiet rooms, retaining an 80 ms onset buffer and a 1.5-second post-speech decoder tail. Removing parallel ONNX inference also reduces work, but
continuous acoustic recognition CANNOT promise zero CPU, zero battery use or no
heat. Redmi 13X thermal/battery and acoustic testing remains mandatory. Android
can deny background activity launches; a secure keyguard is never bypassed.

### Continuous-call exit and personal tools

Continuous capture waits at most 5 seconds for user speech, then returns quietly to
standby without uploading silence or retrying. A completed spoken turn still uses
the existing 700 ms endpoint and waits for Dilara playback completion before reopening
the microphone. Standalone «فعلاً خداحافظ» / «خسته نباشی» end the call locally.
`get_device_status` makes one native telemetry request (no additional polling) and
labels temperature as battery temperature, never CPU temperature. Missing readings
are unknown, not substituted browser values.
Personal fact corrections use `remember_fact.replaces` with the exact previous fact:
the facts list is persisted in one write before tombstoning/removing the old vector.
Other interests are not substring-deleted. Recalled facts enter the following turn's
user context. Clock intents retain their unverified-result semantics: tomorrow is
accepted only when it is the next one-off Clock occurrence; otherwise the caller is
told to set/check the date manually rather than setting an alarm on the wrong day.
No voice, signing key, wake service or thermal polling policy was changed.
