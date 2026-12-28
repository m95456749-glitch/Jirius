# CI-only Android WebView wake IPC harness

This directory is overlaid only in the `wake-ipc` workflow after checking out the requested baseline SHA. Nothing here is part of the app or any release build. The workflow builds/installs a debuggable x86_64 test app on an API 34 emulator and runs Android instrumentation against its live WebView.

Instrumentation seeds the baseline `WakeWordService` companion's real pending sequence and one-shot `PreRoll` via reflection, then evaluates JavaScript in the app WebView. The JavaScript imports the production Tauri `invoke` API for the direct IPC checks. For the listener pass, a temporary CI-only entry import exposes the existing production `WakeWordListener`; only its `transcribe` option is a stub. All native invoke calls are forwarded unchanged and logged for assertions. The workflow does not upload or publish APKs.
