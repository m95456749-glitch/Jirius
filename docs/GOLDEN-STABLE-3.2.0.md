# NEX 3.2.0 stable candidate (3020003)

## Release invariants

- Final named download: `NEX-3.2.0-stable-arm64.apk`.
- Permanent repository keystore and certificate are unchanged. An in-place update
  requires the installed app to have this same certificate and application ID.
- Rust release uses LTO, size optimization and stripping. Application packaging
  explicitly compresses/extracts ARM64 JNI libraries. The delivery preparation also
  runs NDK `llvm-strip --strip-unneeded` on every native library, preserving dynamic
  exports, and byte-compares every non-native payload with its build input.
- Strict order: optimize intermediate -> zipalign -> apksigner sign (v1/v2) ->
  verify official default/API-23 signatures, pinned certificate and alignment ->
  byte-identical delivery copy. No repacking after final signing.
- `janam.wav` is already 24,758 bytes, mono PCM16/24 kHz, 0.514875 seconds. Its
  original Dilara recording is preserved bit-for-bit, not unnecessarily resampled.
  It remains STORED for `openRawResourceFd`. A regression test pins format/size/hash.

## Why the requested 30 MB ceiling is not met by stripping

The prior published APK was measured, not inferred from its total size. Largest
entries, compressed bytes:

| Entry | Bytes |
| --- | ---: |
| wake-fa/graph/Gr.fst | 22,378,070 |
| wake-fa/am/final.mdl | 14,133,651 |
| wake-fa/ivector/final.ie | 9,521,922 |
| wake-fa/graph/HCLr.fst | 6,755,468 |
| tts-fa/model.onnx | 13,129,078 |
| janam WAV | 24,758 |

These are model data, not debug symbols. The four Persian wake entries alone
occupy more than 52 MB after compression. Removing them, replacing the acoustic
model or moving it to a first-run download changes offline capability/recognition
behavior. This milestone does not silently do any of those things. A <30 MB
installer would require a separately approved model-delivery/model-change design.
The release must report its actual size, not claim the ceiling was achieved.

## Zero-regression checklist

| Capability | Automated coverage / preserved implementation | Device validation |
| --- | --- | --- |
| 44x44 lower-right call button, floating glass live text | Existing HUD tests, complete frontend suite; CSS unchanged | Redmi visual check pending |
| Dilara +6%, Persian ؟ ! ... | Existing Edge/TTS text tests; native punctuation/PCM limiter tests | Voice/prosody listening pending |
| Wake haptic 45 ms | WakeHaptics tests and golden source guard | Physical vibration pending |
| Relative media volume commands | Persian command tests and native volume tests | Device volume check pending |
| Unified wake-to-call pipeline | Audio and dry-run acceptance/retry/exclusive-mic tests | Screen-off/end-to-end pending |
| Android native STT | Native speech/fallback tests; microphone service manifest checks | Google/Persian recognizer check pending |
| Background microphone lifecycle | Wake service Kotlin tests and merged exported/SDK checks | OEM battery-policy/restart check pending |

Source CI runs audio, dry-run and full frontend regression suites. Android CI runs
release Kotlin unit tests and actual APK validation. These are not equivalent to
an on-device install, thermal or background endurance test. A universal 100% fix
for Android's generic package-invalid message cannot be inferred from signature
verification; obtain the exact package-manager install code when it persists.

## API 34 compatibility rebuild

The application and local phone plugin compile with API 34; the application
explicitly targets 34 with minimum 24. The final merged manifest must contain
`extractNativeLibs=true`; `aapt dump badging` must report exactly SDK 24 / target 34.
The build number was incremented to 3020003 to identify this update.
WebKit, Activity, AppCompat and CameraX use API-34-compatible releases instead of
versions that require a newer compile SDK. The API-35+ `assetsPaths` configChanges
flag was removed; all API-34 configuration flags remain.

A target SDK above the installed OS is not in itself an unknown APK format or a
proven cause of INSTALL_PARSE_FAILED. This rebuild honors the API-34 constraint
without claiming that it establishes the cause of a device-specific install error.
