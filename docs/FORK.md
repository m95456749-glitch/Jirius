# Jirius — fork scope

Jirius is a personal, Persian-language edition of **JARVIS** for Android. It is not a rewrite:
the upstream project [`AnaaySampat/jarvis`](https://github.com/AnaaySampat/jarvis) was imported
**unchanged at tag `v3.1.0`** — full Git history and the MIT license preserved — and then
Persian-ised additively. The upstream repository is not modified by this fork.

This document records exactly what Jirius changes and what it deliberately keeps, so a reader
can tell a fork change from an upstream behaviour.

## Base

- Upstream: `https://github.com/AnaaySampat/jarvis`
- Imported tag: `v3.1.0` (`0c6916e3bb22fd51ddbb7046df5f83cca10c1528`)
- License: MIT, unchanged
- Architecture: unchanged (React HUD → TypeScript brain → Rust core/wasm → Rust shell → Kotlin
  `tauri-plugin-phone`)

## What changes

### 1. Name

| Item | Value |
| --- | --- |
| Package / product | `jirius-studio-gui`, titles `Jirius` |
| Crates | `jirius-core` (lib `jirius_core`), `jirius-studio-gui` (lib `jirius_studio_gui_lib`) |
| wasm artifact | `core/pkg/jirius_core.wasm` |

### 2. Language is a first-class setting

- Default UI language is **Persian (`fa`)**; **English (`en`)** remains available and is the
  fallback for anything untranslated.
- `src/i18n.js` provides `t(source, vars)`, `setLanguage`/`getLanguage`, `registerStrings`,
  `useLanguage`. Keys are the English source strings; translations live in
  `src/i18n.strings.js`. An untranslated key renders as its English source.
- The language travels through the existing config path: `BrainConfig.language` →
  `toBrainConfig` → `sysInfo.language` → `App.jsx` effect → `setLanguage`. `sendConfig`
  persists it. No storage key or schema changed.
- Dates and numbers use the language's locale (`fa-IR` / `en-GB`).

### 3. Persian speech in and out

- **Input:** Whisper (Groq) and Chirp (Vertex) receive a `language` (`fa`/`en`) and a Persian
  vocabulary prompt (`WHISPER_PROMPT_FA`). Persian transcripts get the same hallucination
  screening as English, plus Persian filler phrases and the Persian prompt echo.
- **Output:** the Android TTS plugin takes a language (`fa` → `fa-IR`), falls back to English
  when no Persian voice exists, and reports `tts_language_status` so the UI can say so
  honestly. The JS WebSpeech path picks a voice by `fa-IR`/`en-US`.
- **Wake word:** `WAKE_PHRASE_FA` recognises «های/هِی/هی جیریوس». The on-device engine still
  listens for the English wake word; the Persian matcher is an additional JS-layer check.
- **Direct commands:** `persianCommands.ts` maps Persian everyday commands to the existing
  English direct commands, so the Rust core and tool dispatch stay one-directional.

### 4. Persian strings

UI strings were moved to `t()` at render, module by module (home cards, HUD panels, widgets,
settings, boot/setup/update, assist/control/health/passkey, app shell/overlays/remote screens,
tasks/tools/command palette/artifacts, and the whole gestures workspace). Pose and action
names stay English in storage and are translated at render through `presentation.js`
accessors, so saved data remains compatible.

### 5. Honest reporting

Where a Persian capability cannot be verified in this environment (notably a real Persian TTS
voice and on-device wake-word accuracy), the UI says so rather than claiming support.

## What deliberately does not change

- **No capability removed.** Every upstream feature — voice/text chat, memory, tools and
  playbooks, conversation management, model providers, web, Android features, settings — is
  present.
- **The audio/voice system is not rewritten.** Only the language plumbing described above was
  added; capture, VAD, transcription and TTS engines are upstream code.
- **No secrets.** No API key, token or personal data was added to the repository.
- **No paid service.** No subscription, telemetry or external paid dependency was introduced.
- **No gratuitous settings changes.** Defaults other than language are upstream's.
- **Native identity kept:** `applicationId`/namespace `com.jarvis.app`, Kotlin packages
  `com.jarvis.phone.Jarvis*`, the storage key `jarvis.android.config.v1`, native command names,
  the `jarvis-studio-gui/` path and the `jarvis_test` AVD are intentionally unchanged, so
  installed apps, saved data and CI keep working.
- **Not renamed away:** provider names (`Gemini`, `Vertex AI`), gamepad key letters
  (W/A/S/D/Ctrl/E/R/F/Esc), the `Aura Android` payload name and the `.` list separator are
  left as-is on purpose.

## Known gaps

- Gesture status messages are translated at the render boundary; a few dynamic messages built
  by string concatenation still fall back to English.
- The Rust core's direct-command matcher is English-only by design; Persian commands are
  normalised in the TypeScript layer before dispatch.
- A real-device Persian TTS voice and wake-word accuracy are unverified in this environment.

## Verification

`npm ci`, `npm run typecheck` and `npm run lint` pass. The full `npm run build` / `npm test`
require a Rust/Android toolchain and the wasm core, which this environment cannot produce;
an esbuild bundle of `src/main.jsx` is used as a build substitute.
