# Vosk offline Android probe — prepared, not built

Separate test-only app `org.arvo.voskprobe`; no `INTERNET` permission and no changes to product STT. Android ARM64 compatibility, build, model loading and the Redmi remain **untested**. It is not a product release or a complete offline assistant. Do not ship the mirror or app before checking provenance, licenses and notices.

## Required local files and download budget

No dependencies or model are fetched by this module. Before acquiring anything, identify exact versions, license/notice, publisher, SHA-256 and sizes of the Vosk Android AAR, JNA and each missing build dependency. The existing Gradle wrapper specifies 8.14.3 and AGP 8.11.0; JDK 17 and Android SDK 36 are required. This workspace currently has neither Android SDK/JDK/Gradle caches nor Vosk/JNA Android artifacts. Their exact combined download size is **unknown**; obtain the missing artifact sizes and approval before downloading. Do not assume an AAR includes the necessary JNA native binaries or matches the target device's page size.

- `libs/vosk.aar`: locally supplied, inspected AAR containing `jni/arm64-v8a/libvosk.so` and compatible Java API (`org.vosk.Model` and `Recognizer`).
- Exactly one `libs/jna.aar` or `libs/jna.jar`, compatible with that Vosk artifact and Android ARM64, including any separately needed native library. Confirm license/NOTICE and inspect actual archive. A local JAR containing nested `.so` files may not automatically package those native libraries; a compatible AAR is preferable when verified. No version has been selected or verified here.
- Model: this prototype checks the 14 inference files against `../ci/results/vosk-mirror-file-hashes.json`, the **previously tested mirror**, total 100,717,636 bytes. The source `/tmp/arvo-next/vosk/` is temporary and might disappear. Mirror identity is not verified against the official model, and license/provenance must be reviewed before use. An official-model archive was previously reported as 53,431,220 bytes, but was not retrieved here. Its unpacked bytes may not match the mirror checks; do not bypass verification. A successful hash check means only agreement with the mirror, not official provenance.

The `libs/` directory and model data are gitignored. No model, dependency, voice or report should be committed.

## Build later, only once prerequisites and their sizes are approved

With a properly provisioned Android build machine and inspected files already present:

```sh
cd audio-lab
./gradlew --offline :vosk-probe:assembleDebug
```

`--offline` intentionally fails if Gradle/AGP or their transitive dependencies are missing. It must not silently fetch them. The task checks only that a Vosk AAR contains the ARM64 library and that exactly one local JNA file exists; this is **not** a complete JNA/ABI/license/version/16-KiB-page check. Build success is not device validation. This module and Java calls have not been compiled against a concrete AAR yet.

## Device run later (requires explicit installation approval)

The new application ID is distinct from the main app and the existing `org.arvo.audiolab`. Check first whether `org.arvo.voskprobe` is already installed and inspect its signature before any update; do not delete or uninstall the user's app/data. Using a trusted machine with adb, and the same mirror files already available locally there:

1. Install the debug APK only after verifying the above (`vosk-probe/build/outputs/apk/debug/vosk-probe-debug.apk`); start the app once to create its app-specific external files directory.
2. Copy the directories `am`, `conf`, `graph`, `ivector` into `/sdcard/Android/data/org.arvo.voskprobe/files/model/` using an authorized local transfer. Android/adb versions can restrict this directory; if so, use an approved debug-access transfer procedure instead, without weakening device security. The app verifies file sizes and hashes before loading and fails closed if anything differs. This requires about 100.7 MB transfer and free storage, excluding APK/runtime.
3. On the device, tap **Verify and load**, grant microphone permission, then **Record and transcribe**. Speak briefly; tap Stop or wait up to 10 seconds. It shows recognized text, model load time (excluding file hash verification), recorded-audio duration, decode time and PSS at several explicit snapshots. These snapshots are **not peak RAM**. The app does not save audio or call a cloud service.
4. The result stays on screen until replaced. Tap **Save latest result locally** only if desired; it overwrites app-private `files/latest-report.txt`, containing the transcript and metrics. On a trusted adb host with a debuggable app, it can be read with `adb exec-out run-as org.arvo.voskprobe cat files/latest-report.txt > vosk-report.txt`. Treat that file as sensitive. No data is saved without the button.

The diagnostic copies Vosk result segments plus the final result; it has not been validated for audio correctness, runtime cancellation, latency or memory on Android. App backgrounding requests recording to stop and discards its result; decoding/model loading is not guaranteed immediately interruptible. The current app cannot validate headset, barge-in, TTS, brain or automatic device integration. Report problems honestly; never infer Redmi performance from Linux.
