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
