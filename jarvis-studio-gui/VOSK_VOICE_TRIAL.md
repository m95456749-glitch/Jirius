# Persian foreground voice trial (incomplete Android build)

This is an experimental build variant, **not an APK and not yet tested on Android**. `VITE_VOSK_OFFLINE=1` selects local Vosk WASM for the explicit **voice conversation** session only. Its transcript enters the existing brain, which needs a configured provider, network and any applicable account/quota. Responses use the existing Persian TTS path. The session waits for playback to finish before opening the microphone for the next turn. Stop/background cancels the session. Local transcription failure stops it; there is no automatic cloud STT fallback. Ordinary tap-to-talk and wake-word paths are unchanged and may use cloud STT: do not use them if audio must remain local.

## Building later on a suitable machine

1. Provide JDK 17, Rust/Cargo with `wasm32-unknown-unknown` and `aarch64-linux-android`, Android SDK 36, NDK and the Gradle/Android dependencies required by the existing Tauri Android project. This workspace lacks these tools. Access to standard Rust, Gradle, Maven and Android SDK download hosts may be needed.
2. Build the local Vosk model archive from the already available mirror: `python3 scripts/prepare-vosk-browser-model.py /path/to/model`. It validates the 14 inference files against the recorded mirror manifest; the generated ignored file is `jarvis-studio-gui/public/vosk/fa-model.tar.gz`. It **does not prove identity with the official archive** or clear all distribution rights. Current archive: 52,885,917 bytes; unpacked mirror files 100,717,636 bytes. The WebView also stores an extracted model in IndexedDB, so device storage and RAM will exceed the archive size.
3. For the existing built-in Piper/Ganji-Adabi Persian TTS, `node scripts/fetch-tts-fa.mjs` fetches the pinned sherpa AAR and model archive, verifies their SHA-256 hashes, and prepares the plugin assets. Reported release sizes: 38,691,998 + 20,746,706 = 59,438,704 bytes, excluding toolchain/transitives. These assets were not available or downloaded in this workspace; their complete license/notice ancestry and Android behavior remain to be validated. Without them the app uses device TTS, whose Persian availability and naturalness are not guaranteed. The earlier tiny-ava preference is not integrated in Android.
4. From `jarvis-studio-gui`, once all prerequisites are present:

   ```sh
   VITE_VOSK_OFFLINE=1 npx tauri android build --debug --apk --target aarch64 --config src-tauri/tauri.vosk.conf.json
   ```

   This configuration adds the `blob:` worker permission needed for the Vosk WASM worker. The normal build does not enable this local STT variant. The command has **not** built an APK here: it stopped because Cargo is absent; further build issues may remain. This debug build uses the existing `com.arvo.app` application ID. Check the installed app and signing identity before installing; do not uninstall it or clear its data to force installation. A debug key usually cannot update a release-signed installation.

## Testing once built and installed

Configure a chat provider/key in the existing settings, select Persian, and ensure the built-in Persian voice is present or an appropriate Persian system voice is installed. In the chat screen start **voice conversation**. If Android asks for microphone permission, grant it and start the session again; capture does not start while permission is pending. Speak Persian and allow silence to end the turn. Wait for the response to finish; speak again after the mic reopens. Stop from the same control. Persian voice unavailability or playback errors stop the session and report a warning, rather than counting an accepted API call as playback. This is foreground, half-duplex only; no wake word or barge-in is required. The spoken transcript is sent as text to the configured brain provider; this does not make the whole assistant offline. Keys, transcripts and audio are sensitive.

The WASM recognizer and model were smoke-tested twice on the same Persian WAV in Linux Chromium, and the session logic was tested with mocked engines. Those checks do not establish microphone access, performance, Persian TTS quality or stability on Redmi 13X. Treat this as development work until an actual APK and device test exist.
