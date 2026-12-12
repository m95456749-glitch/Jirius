# ARVO Audio Lab: offline Whisper experiment

Independent app `org.arvo.audiolab`, API 24+, arm64-v8a; no INTERNET permission and no cloud fallback. This branch uses whisper.cpp v1.9.6 and the upstream multilingual tiny q5_1 ggml model (not tiny.en). The model is bundled and is copied to app-private storage after SHA-256 verification. The app sends recorded or imported PCM16 mono 16 kHz WAV audio (up to 30 seconds) to a native offline recognizer; language choices are Persian, English or auto. Text, elapsed time and Java/native heap samples are displayed in memory; samples are not persisted. This is an experimental debug APK, not a Redmi performance or quality guarantee.

`Stop transcription` signals the native `abort_callback`, suppresses stale results and frees the context only after decode returns. Copy and model initialization cannot currently be interrupted; cancellation can therefore take longer during those stages. Never free the context concurrently with decode. The activity stops capture and requests cancellation on backgrounding.

## Build

CI downloads and SHA-256 checks the exact source archive and the official converted MIT model before building; build-time network is required, app runtime network is not. Local builders need JDK 17, Android SDK 36, Android NDK, CMake, the pinned source extracted at `vendor/whisper.cpp` and the pinned model at `app/src/main/assets/models/ggml-tiny-q5_1.bin`. See `MODELS.md` and `.github/workflows/audio-lab.yml`; run `./gradlew :app:testDebugUnitTest :app:assembleDebug`.

The JVM tests simulate the controller and validate WAV parsing; they are not model inference tests. The separate C++ host test runs real inference on synthesized Persian and English WAV, tests cancellation and runs 100 sequential inferences. A host pass is not an Android JNI, real-device, airplane-mode, microphone, Bluetooth, voice quality or memory-leak proof. Results and errors are in the CI artifact.
