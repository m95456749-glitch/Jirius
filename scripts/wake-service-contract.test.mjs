import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const java = 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/java/';
const service = readFileSync(java + 'WakeWordService.kt', 'utf8');
const manifest = readFileSync('jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/AndroidManifest.xml', 'utf8');

// Source contracts only: Android background-launch/OEM behavior still needs device testing.
test('wake listener stays a visible microphone FGS across task removal, with an explicit Stop', () => {
  assert.match(manifest, /android.permission.FOREGROUND_SERVICE_MICROPHONE/);
  assert.match(manifest, /android.permission.WAKE_LOCK/);
  assert.match(manifest, /android:name="com.jarvis.phone.WakeWordService"[\s\S]*?android:stopWithTask="false"/);
  assert.match(service, /ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE/);
  assert.match(service, /\.setOnlyAlertOnce\(true\)/);
  assert.match(service, /\.setSilent\(true\)/);
  assert.match(service, /\.addAction\(0, "Stop", stopPending\)/);
  assert.match(service, /return START_STICKY/);
  assert.match(service, /!enabled\(this\) \|\| isStoppedByUser/);
  assert.match(service, /return START_NOT_STICKY/);
});
test('screen-off detection has only a ten-second event CPU lease with cleanup', () => {
  assert.match(service, /PARTIAL_WAKE_LOCK/);
  assert.match(service, /setReferenceCounted\(false\)/);
  assert.match(service, /if \(!detectionWakeLock.isHeld\) detectionWakeLock.acquire\(10_000L\)/);
  assert.doesNotMatch(service, /acquire\(RECYCLE_INTERVAL_MS|renewListeningPower/);
  assert.match(service, /private fun pauseForSpeechInternal\(released:[\s\S]*?releaseDetectionPower\(\)/);
  assert.match(service, /override fun onDestroy\(\)[\s\S]*?releaseDetectionPower\(\)/);
  assert.match(service, /onClip = \{ audio, speech ->\s*releaseDetectionPower\(\)/);
  const detected = service.slice(service.indexOf('onDetected = { _ ->'), service.indexOf('// Arrives once the command'));
  assert.ok(detected.indexOf('acquireDetectionPower()') < detected.indexOf('chime.play(announce)'));
});
test('native microphone blocks on microbuffers and fails honestly on OS silence', () => {
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  assert.match(manager, /AudioRecord.READ_BLOCKING/);
  assert.match(manager, /isClientSilenced == true/);
  assert.match(manager, /throw MicrophoneSilenced\(\)/);
  assert.match(manager, /WakeRecoveryBudget\(\)/);
  assert.match(manager, /if \(n > 0\) emit\(buf.copyOf\(n\)\) else delay\(80L\)/);
  assert.match(service, /onFailure = \{ reason ->[\s\S]*?stopSelf\(\)/);
  assert.match(service, /onReady = \{/);
});
test('cue happens locally before UI callback and never dismisses secure keyguard', () => {
  const detected = service.slice(service.indexOf('onDetected = { _ ->'), service.indexOf('// Arrives once the command'));
  assert.match(detected, /val announce: \(Boolean\) -> Unit/);
  assert.match(detected, /chime\.play\(announce\)/);
  assert.match(detected, /setCaptureLease\(true\)/);
  assert.doesNotMatch(service, /ToneGenerator|TextToSpeech|\.speak\(/);
  const inbox = readFileSync(java + 'AssistInbox.kt', 'utf8');
  assert.doesNotMatch(inbox, /isKeyguardLocked != false\) return/);
  const activity = readFileSync('jarvis-studio-gui/src-tauri/gen/android/app/src/main/java/com/arvo/app/MainActivity.kt', 'utf8');
  assert.match(activity, /setTurnScreenOn\(true\)/);
  assert.match(activity, /setTurnScreenOn\(false\)/);
  assert.match(activity, /setShowWhenLocked\(true\)/);
  assert.doesNotMatch(activity, /requestDismissKeyguard|FLAG_DISMISS_KEYGUARD/);
});
test('every advertised device action has a native branch', () => {
  const phone = readFileSync('jarvis-studio-gui/src/brain/tools/definitions/phone.ts', 'utf8');
  const actions = [...phone.split('export const DEVICE_ACTIONS = [')[1].split(']')[0].matchAll(/"([a-z_]+)"/g)].map(m => m[1]);
  const native = readFileSync(java + 'DirectActions.kt', 'utf8');
  const handled = new Set([...native.matchAll(/^\s*"([a-z_]+)" ->/gm)].map(m => m[1]));
  assert.deepEqual(actions.filter(action => !handled.has(action)), []);
});
test('Persian acoustic detection feeds the same local cue/capture path, without another microphone', () => {
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  const spotter = readFileSync(java + 'PersianWakeSpotter.kt', 'utf8');
  assert.match(manager, /persian\.accept\(chunk\)/);
  assert.doesNotMatch(manager, /predictWakeWord|hey_jarvis/);
  assert.match(manager, /throw WakeHandoff\(\)[\s\S]*?catch \(_: WakeHandoff\)[\s\S]*?onDetected\(1f\)/);
  assert.match(spotter, /Recognizer\(model, 16000f, grammar\)/);
  assert.match(spotter, /partialResult/);
  assert.doesNotMatch(spotter, /AudioRecord\(|SpeechRecognizer\.|https?:\/\//);
});
test('hardware permissions and failure guards are declared', () => {
  for (const permission of ['CAMERA', 'FLASHLIGHT', 'WRITE_SETTINGS']) {
    assert.ok(manifest.includes(`android.permission.${permission}`));
  }
  assert.match(manifest, /android.intent.category.LAUNCHER/);
  assert.match(manifest, /android.permission.BIND_ACCESSIBILITY_SERVICE/);
  const native = readFileSync(java + 'DirectActions.kt', 'utf8');
  assert.match(native, /catch \(e: SecurityException\)/);
  assert.match(native, /Settings.System.canWrite/);
  assert.match(native, /JarvisAccessibilityService/);
});
test('Nex acknowledgement is a small local Persian clip, with a full listening window and echo masking', () => {
  const wav = readFileSync('jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/res/raw/janam.wav');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.ok(wav.length > 10000 && wav.length < 40000);
  const capture = readFileSync(java + 'WakePreRoll.kt', 'utf8');
  assert.match(capture, /MIN_LISTEN_MS = 1_000L/);
  assert.match(capture, /SILENCE_MS = 1_000L/);
  assert.match(service, /chime\.play\(announce\)/);
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  assert.match(manager, /maskPlayback = acknowledging\(\)/);
  assert.doesNotMatch(manager, /OnnxModelRunner|predictWakeWord/);
});

test('night wake handoff prioritizes local main-thread audio and leaves service alive on task removal', () => {
  assert.match(service, /recycleHandler\.postAtFrontOfQueue/);
  assert.match(service, /chime\.play\(announce\)/);
  const removal = service.slice(service.indexOf('override fun onTaskRemoved'), service.indexOf('override fun onDestroy'));
  assert.match(removal, /super\.onTaskRemoved/);
  assert.doesNotMatch(removal, /shutdown\(|setEnabled\(/);
  assert.match(removal, /enabled\(this\) && !isStoppedByUser && !pausedForSpeech/);
  assert.match(removal, /if \(manager\?\.hasActiveJob != true\)[\s\S]*scheduleRecovery\(\)/);
  assert.match(removal, /catch \(error: RuntimeException\)/);
  const plugin = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  const destruction = plugin.slice(plugin.indexOf('override fun onDestroy'), plugin.indexOf('fun getDeviceStats'));
  assert.match(destruction, /detachedClientCleanup/);
  assert.match(destruction, /cancelSpeech \{ releaseDetachedCapture\(\) \}/);
  assert.doesNotMatch(destruction, /WakeWordService\.shutdown\(/);
  assert.match(service, /service\.captureRevision == revision && !service\.handoffPending/);
});

test('native handoff uses requested pause hints, completion callback and low ongoing channel', () => {
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  for (const name of ['EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS', 'EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS', 'EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS']) assert.ok(speech.includes(name));
  assert.match(service, /if \(chime == null\) announce\(false\)/);
  assert.match(service, /NotificationManager.IMPORTANCE_LOW/);
  assert.match(service, /NotificationCompat.PRIORITY_LOW/);
});

test('Android wake uses only the native mic owner while JS polls the bridge', () => {
  const wakeword = readFileSync('jarvis-studio-gui/src/brain/platform/wakeword.ts', 'utf8');
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(wakeword, /start\(\): void \{[\s\S]{0,350}if \(this\.on \|\| !inTauri\(\)\) return/);
  assert.match(wakeword, /invoke<\{ ok: boolean; summary: string \}>\("plugin:phone\\|start_wake_word"/);
  assert.match(wakeword, /invoke\("plugin:phone\\|poll_wake_word"\)/);
  assert.doesNotMatch(wakeword, /navigator\.mediaDevices|getUserMedia\s*\(|new AudioContext|new MediaRecorder|onnxruntime/i);
  assert.match(voice, /syncWakeWord\(wanted\)/);
  assert.match(service, /bindRecognizerActivity\(activity: android\.app\.Activity\)/);
  assert.match(service, /speechRecognizerContext\(applicationContext\)/);
  assert.match(service, /!activity\.isFinishing && !activity\.isDestroyed/);
  const phone = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  assert.match(phone, /WakeWordService\.bindRecognizerActivity\(activity\)/);
  assert.match(phone, /WakeWordService\.clearRecognizerActivity\(activity\)/);
  // Voice response and tap-to-talk remain separate; wake-word boot never starts a JS mic.
  assert.doesNotMatch(voice.slice(voice.indexOf('const wanted ='), voice.indexOf('syncWakeWord(wanted)')), /navigator\.mediaDevices|getUserMedia\s*\(|new AudioContext|new MediaRecorder|onnxruntime/i);
});

test('native final transcript survives task removal through Activity intent into the existing voice turn', () => {
  const activity = readFileSync('jarvis-studio-gui/src-tauri/gen/android/app/src/main/java/com/arvo/app/MainActivity.kt', 'utf8');
  const inbox = readFileSync(java + 'AssistInbox.kt', 'utf8');
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(service, /AssistInbox\.surfaceForWake\(applicationContext, transcript, seq\)/);
  assert.match(inbox, /putExtra\("WAKE_AUTO_COMMAND", autoCommand\)/);
  assert.match(inbox, /putExtra\("WAKE_AUTO_COMMAND_SEQ", seq\)/);
  assert.match(activity, /getStringExtra\("WAKE_AUTO_COMMAND"\)/);
  assert.match(inbox, /Intent\.FLAG_ACTIVITY_NEW_TASK or Intent\.FLAG_ACTIVITY_SINGLE_TOP/);
  assert.match(activity, /nex-wake-auto-command/);
  assert.match(voice, /addEventListener\("nex-wake-auto-command"/);
  assert.match(voice, /deliverWakeRef\.current\(text,/);
  assert.match(voice, /sendHeard\(text, heard, true\)/);
});

test('task swipe cannot kill the wake process: Android prevents exit, and the wake chain starts STT natively', () => {
  const rust = readFileSync('jarvis-studio-gui/src-tauri/src/lib.rs', 'utf8');
  assert.match(rust, /tauri::RunEvent::ExitRequested \{ api, code, \.\. \} =>/);
  assert.match(rust, /#\[cfg\(target_os = "android"\)\][\s\S]*?if code\.is_none\(\) \{\s*api\.prevent_exit\(\);/);
  assert.match(rust, /extern "C" \{\s*fn _exit\(status: i32\) -> !;\s*\}/);

  // Native-only chain: janam completion starts the recognizer in Kotlin, no JS round-trip.
  assert.match(service, /private fun startWakeNativeSpeech\(seq: Int/);
  assert.match(service, /startWakeNativeSpeech\(seq\)/);
  assert.match(service, /NativeSpeechSession\(/);
  assert.match(service, /wakeAudioFocus\?\.acquire|focus\.acquire/);
  assert.match(service, /WakeNativeSpeechPolicy\.eligible\(/);
  assert.match(service, /ACTION_NATIVE_SPEECH/);
  // The recognizer starts from the acknowledgement's completion callback (janam first).
  const detected = service.slice(service.indexOf('onDetected = { _ ->'), service.indexOf('// Arrives once the command'));
  const announce = detected.slice(detected.indexOf('val announce: (Boolean) -> Unit'));
  assert.ok(announce.indexOf('startWakeNativeSpeech(seq)') > 0);
  assert.ok(announce.indexOf('startWakeNativeSpeech(seq)') < announce.indexOf('onDetected?.invoke()'));
  assert.match(detected, /chime\.play\(announce\)/);
  // The janam branch still continues when the clip is missing (no synthesized fallback).
  assert.match(service, /if \(chime == null\) announce\(false\)/);
  // The service never speaks through TTS; the acknowledgement stays the local MediaPlayer.
  assert.doesNotMatch(service, /ToneGenerator|TextToSpeech|\.speak\(/);

  const focus = readFileSync(java + 'WakeAudioFocus.kt', 'utf8');
  assert.match(focus, /AudioManager\.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE/);
  assert.match(focus, /USAGE_ASSISTANT/);
  assert.match(focus, /MODE_IN_CALL/);

  const policy = readFileSync(java + 'WakeNativeSpeechPolicy.kt', 'utf8');
  assert.match(policy, /CONSENT = "audio-transcription-v1"/);
  assert.match(policy, /fun localProvider\(provider: String\?\) = provider == "android"/);
  // Zero-touch: only the microphone permission and an installed recognizer gate the chain.
  assert.match(policy, /recordAudioGranted && recognizerAvailable/);
  assert.match(policy, /\): Boolean = recordAudioGranted && recognizerAvailable/);

  // Session can be rebound to JS's request id and reports finish once.
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /fun bind\(requestId: String\)/);
  assert.match(speech, /private val onFinish: \(JSObject\) -> Unit/);
  assert.match(speech, /if \(!wasDone\) \{/);

  // Poll wakes carries the service-owned recognizer state; JS adopts it, never a second mic.
  const plugin = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  assert.match(plugin, /res\.put\("nativeSpeech", WakeWordService\.nativeSpeechState\(\)\)/);
  assert.match(plugin, /WakeWordService\.adoptNativeSpeech\(args\.id, args\.action\)/);
  const wake = readFileSync('jarvis-studio-gui/src/brain/platform/wakeword.ts', 'utf8');
  assert.match(wake, /this\.opts\.onNativeWake\(nativeSpeech\)/);
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(voice, /native\?\.done === true/);
});

test('voice-endpointing extras are tuned for the wake conversation (600/600/1200 ms)', () => {
  const policy = readFileSync(java + 'NativeSpeechPolicy.kt', 'utf8');
  assert.match(policy, /COMPLETE_SILENCE_MS = 600L/);
  assert.match(policy, /POSSIBLY_COMPLETE_SILENCE_MS = 600L/);
  assert.match(policy, /MINIMUM_INPUT_MS = 1200L/);
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.POSSIBLY_COMPLETE_SILENCE_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, NativeSpeechPolicy\.MINIMUM_INPUT_MS/);
  assert.doesNotMatch(speech, /engine\.speak\(/);
});

test('zero-touch STT: main-looper confinement, standard Persian mode, Error 12 retry, stage toasts', () => {
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  // Recognizer creation/start hops to the main looper if a caller ever posts elsewhere.
  assert.match(speech, /if \(Looper\.myLooper\(\) != Looper\.getMainLooper\(\)\)/);
  assert.match(speech, /handler\.post \{ start\(requestId, language, pcm\) \}/);
  // Persian STT is standard online-capable mode; no offline-only flag is sent.
  assert.doesNotMatch(speech, /EXTRA_PREFER_OFFLINE/);
  assert.match(speech, /beginRecognizer\(requestId, pcm\)/);
  assert.match(speech, /LANGUAGE_MODEL_FREE_FORM/);
  assert.match(speech, /ERROR_LANGUAGE_UNAVAILABLE/);
  assert.match(speech, /languageUnavailableRetryUsed/);
  assert.match(speech, /retryWithoutOfflinePreference\(mine, pcm\)/);
  assert.match(speech, /STT_LANGUAGE_UNAVAILABLE: 12/);
  assert.match(speech, /WakeDiagnostics\.listening\(context\)/);
  assert.match(speech, /WakeDiagnostics\.error\(context, code\)/);

  const service = readFileSync(java + 'WakeWordService.kt', 'utf8');
  const start = service.slice(service.indexOf('private fun startWakeNativeSpeech'), service.indexOf('/** UI-only accelerator'));
  assert.match(start, /android\.os\.Looper\.myLooper\(\) != android\.os\.Looper\.getMainLooper\(\)/);
  assert.match(start, /WakeDiagnostics\.wake\(applicationContext\)|WakeDiagnostics\.error\(applicationContext/);
  // Janam is silenced and audio focus released/re-requested before the recognizer starts.
  assert.ok(start.indexOf('acknowledgement?.silence()') > 0);
  assert.ok(start.indexOf('acknowledgement?.silence()') < start.indexOf('focus.acquire'));
  assert.ok(start.indexOf('wakeAudioFocus?.release()') < start.indexOf('focus.acquire'));
  // Every silent skip leaves a log/diagnostic instead of returning without a trace.
  assert.match(start, /WAKE_STT_SKIPPED: /);
  assert.match(start, /WakeDiagnostics\.error\(applicationContext, "FOCUS"\)/);
  assert.match(start, /WakeDiagnostics\.error\(applicationContext, "BUSY"\)/);
  assert.match(start, /WakeDiagnostics\.error\(applicationContext, reason\)/);

  const ack = readFileSync(java + 'WakeAcknowledgement.kt', 'utf8');
  assert.match(ack, /fun silence\(\)/);
  assert.match(ack, /audio\.pause\(\)/);

  const diag = readFileSync(java + 'WakeDiagnostics.kt', 'utf8');
  assert.match(diag, /\[NEX: WAKE\]/);
  assert.match(diag, /\[NEX: LISTENING\]/);
  assert.match(diag, /\[NEX: ERR_\$code\]/);

  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  assert.match(manager, /val hasActiveJob: Boolean[\s\S]*job\?\.isActive == true/);
  assert.match(manager, /if \(previous\?\.isActive == true\) return true/);
  assert.match(manager, /job = null[\s\S]*microphoneActive = false/);

  const prewarm = service.slice(service.indexOf('private fun prewarmEdgeTtsForWake'), service.indexOf('private fun startWakeNativeSpeech'));
  assert.match(prewarm, /SecureSecretStore\(applicationContext\)\.get\(EDGE_TTS_CONSENT\) == EDGE_TTS_CONSENT_VERSION/);
  assert.match(prewarm, /EdgeTtsWebSocket\.prewarm\("fa-IR-DilaraNeural"\)/);
  assert.match(prewarm, /nex-edge-prewarm/);

  const phone = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  const bridge = phone.slice(phone.indexOf('fun nativeSpeech(invoke: Invoke)'), phone.indexOf('fun getDeviceStats(invoke: Invoke)'));
  assert.match(bridge, /android\.os\.Handler\(android\.os\.Looper\.getMainLooper\(\)\)\.post \{/);
  const adoption = bridge.slice(bridge.indexOf('hasServiceNativeSpeech'), bridge.indexOf('val adopted'));
  assert.doesNotMatch(adoption, /secureSecrets\.get|cloudAudioProvider/);
  assert.match(adoption, /RECORD_AUDIO/);
});
