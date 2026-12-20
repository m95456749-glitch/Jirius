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
  assert.match(manager, /Process.THREAD_PRIORITY_AUDIO/);
  assert.match(manager, /recordingState == AudioRecord.RECORDSTATE_RECORDING/);
  assert.match(service, /rearmAudioWorker\.launch \{[\s\S]*?delay\(300L\)/);
  assert.match(service, /safeToast\("\[NEX: RE-ARMING\]"\)/);
  assert.match(service, /safeToast\("\[NEX: WAKE_ARMED: R_STATE=\$recordingState\]"\)/);
  assert.match(service, /MIC_REARM_FAILED_\$readCode/);
  assert.match(service, /safeToast\("\[NEX: REARM_EX: \$exceptionName\]"\)/);
  assert.match(service, /private fun resumeAfterSpeechInternal\(\)[\s\S]*scheduleSpeechRearm\(\)/);
  assert.match(service, /rearmReadinessWatchdog[\s\S]*TimeoutException/);
  assert.match(manager, /CoroutineExceptionHandler/);
  assert.match(manager, /onFailure\("REARM_EX:/);
  assert.match(manager, /recordingState == AudioRecord.RECORDSTATE_RECORDING/);
  assert.match(manager, /onReady\(recordingState\)/);
  assert.match(manager, /if \(n < 0\)[\s\S]*AudioRecord\.read failed code=\$n; recreating recorder[\s\S]*throw IllegalStateException/);
  assert.match(manager, /rec\.release\(\)/);
  const releaseLease = service.slice(service.indexOf('private fun setCaptureLease'), service.indexOf('private val recycleHandler'));
  assert.match(releaseLease, /else \{[\s\S]*scheduleSpeechRearm\(\)/);
  assert.doesNotMatch(releaseLease, /else \{[\s\S]*resumeAfterSpeechInternal\(\)/);
  assert.match(manager, /isClientSilenced == true/);
  assert.match(manager, /throw MicrophoneSilenced\(\)/);
  assert.match(manager, /WakeRecoveryBudget\(\)/);
  assert.match(manager, /if \(n > 0\) \{[\s\S]*?readinessReported = true[\s\S]*?onReady\(recordingState\)[\s\S]*?emit\(buf\.copyOf\(n\)\)/);
  assert.match(service, /rearmAudioWorker\.launch[\s\S]*?resumed\.start\(\)/);
  assert.match(service, /safeToast\("\[NEX: REARM_START\]"\)/);
  assert.match(service, /safeToast\("\[NEX: AR_TEARDOWN\]"\)/);
  assert.match(manager, /onAudioStage\("AR_INIT"\)/);
  assert.match(manager, /onAudioStage\("AR_STARTING"\)/);
  assert.match(service, /awaitReleasedBounded\(300L\)/);
  assert.match(service, /TimeoutException.*AR_TEARDOWN exceeded 300ms/s);
  assert.match(service, /onFailure = \{ reason ->[\s\S]*?stopSelf\(\)/);
  assert.match(service, /onReady = \{/);
});
test('field stage Toasts use the exact Persian diagnostics on the main looper', () => {
  const diagnostics = readFileSync(java + 'WakeDiagnostics.kt', 'utf8');
  for (const text of [
    '[NEX - ۱] 🟢 بیدارباش: کلمه نکس شنیده شد',
    '[NEX - ۲] 🎙️ در حال شنیدن صحبت شما...',
    '[NEX - ۳] ⚙️ پایان گفتار / آزادسازی میکروفون',
    '[NEX - ۴] 🔊 بررسی سلامت خط صدا',
    '[NEX - ۵] ✅ آماده‌باش کامل: بگو نکس!',
    '[NEX - ⚠️] نجات اضطراری: میکروفون به اجبار آزاد شد',
  ]) assert.ok(diagnostics.includes(text));
  assert.match(diagnostics, /Looper\.myLooper\(\) == Looper\.getMainLooper\(\)\) showToast\.run\(\) else main\.post\(showToast\)/);
  assert.match(service, /WakeDiagnostics\.wakeArmed\(applicationContext\)/);
  assert.match(service, /WakeDiagnostics\.watchdog\(applicationContext\)/);
  assert.match(service, /WakeDiagnostics\.rearmHealth\(applicationContext\)/);
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /WakeDiagnostics\.sttTeardown\(context\)/);
  assert.match(speech, /safeToast\(WakeDiagnostics\.MIC_OPEN_LABEL\)/);
});

test('post-STT native watchdog releases a stuck conversation lease independently of handoffPending', () => {
  const ownership = readFileSync(java + 'MicrophoneOwnership.kt', 'utf8');
  assert.match(service, /private fun armConversationRecoveryWatchdog\(\)[\s\S]*postDelayed\(watchdog, 10_000L\)/);
  assert.match(service, /fun nativeSpeechFinished\(\)[\s\S]*consumeHandoff\(\)[\s\S]*armConversationRecoveryWatchdog\(\)/);
  assert.doesNotMatch(service.slice(service.indexOf('fun consumeHandoff()'), service.indexOf('fun nativeSpeechFinished()')), /armConversationRecoveryWatchdog/);
  const watchdog = service.slice(service.indexOf('private fun armConversationRecoveryWatchdog'), service.indexOf('private val captureLeaseTimeout'));
  assert.match(watchdog, /captureActive = false/);
  assert.match(watchdog, /MicrophoneOwnership\.recoverConversation\(\)/);
  assert.match(watchdog, /resumeAfterSpeechInternal\(\)/);
  assert.match(ownership, /fun recoverConversation\(\)[\s\S]*conversation = false[\s\S]*lease\?\.owner == "native"/);
  const release = service.slice(service.indexOf('private fun setCaptureLease'), service.indexOf('private val recycleHandler'));
  assert.match(release, /cancelConversationRecoveryWatchdog\(\)/);
});

test('post-rearm AudioRecord rejects all-zero PCM and consumes bounded retry budget', () => {
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  const recovery = readFileSync(java + 'WakeRecoveryBudget.kt', 'utf8');
  assert.match(service, /newManager\(verifyStartupAudio = true\)/);
  assert.match(manager, /verifyStartupAudio: Boolean = false/);
  assert.match(manager, /StartupAudioSignalGuard\(\)/);
  assert.match(manager, /MutedAudioPipeline: all-zero PCM during re-arm startup probe/);
  assert.match(manager, /rec\.release\(\)/);
  assert.match(manager, /WakeRecoveryBudget\(\)/);
  assert.match(recovery, /StartupAudioSignalGuard\(private val probeWindowMs: Long = 750L\)/);
  assert.match(recovery, /failures >= 3/);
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
  assert.match(wakeword, /const POLL_MS = 350/);
  assert.doesNotMatch(wakeword, /navigator\.mediaDevices|getUserMedia\s*\(|new AudioContext|new MediaRecorder|onnxruntime/i);
  assert.match(voice, /syncWakeWord\(wanted\)/);
  assert.doesNotMatch(service, /SpeechRecognizer\.(?:createSpeechRecognizer|isRecognitionAvailable)|speechRecognizerContext/);
  const phone = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  assert.match(phone, /NativeSpeechSession\(\s*activity,/);
  // Voice response and tap-to-talk remain separate; wake-word boot never starts a JS mic.
  assert.doesNotMatch(voice.slice(voice.indexOf('const wanted ='), voice.indexOf('syncWakeWord(wanted)')), /navigator\.mediaDevices|getUserMedia\s*\(|new AudioContext|new MediaRecorder|onnxruntime/i);
});

test('post-swipe wake surfaces the Activity; JS consumes native STT and the existing turn', () => {
  const activity = readFileSync('jarvis-studio-gui/src-tauri/gen/android/app/src/main/java/com/arvo/app/MainActivity.kt', 'utf8');
  const inbox = readFileSync(java + 'AssistInbox.kt', 'utf8');
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(service, /AssistInbox\.surfaceForWake\(applicationContext\)/);
  assert.doesNotMatch(service, /AssistInbox\.surfaceForWake\(applicationContext, transcript, seq\)/);
  assert.match(inbox, /putExtra\("WAKE_AUTO_COMMAND", autoCommand\)/);
  assert.match(inbox, /putExtra\("WAKE_AUTO_COMMAND_SEQ", seq\)/);
  assert.match(activity, /getStringExtra\("WAKE_AUTO_COMMAND"\)/);
  assert.match(inbox, /Intent\.FLAG_ACTIVITY_NEW_TASK or Intent\.FLAG_ACTIVITY_SINGLE_TOP/);
  assert.match(activity, /nex-wake-auto-command/);
  assert.match(voice, /addEventListener\("nex-wake-auto-command"/);
  assert.match(voice, /deliverWakeRef\.current\(text,/);
  assert.match(voice, /sendHeard\(text, heard, true\)/);
  assert.match(voice, /onNativeWake: async \(native\)/);
});

test('janam completion starts native STT directly on main before any JS observer callback', () => {
  const phone = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  const detected = service.slice(service.indexOf('onDetected = { _ ->'), service.indexOf('// Arrives once the command'));
  const announce = detected.slice(detected.indexOf('val announce: (Boolean) -> Unit'));
  const micCleanup = manager.slice(manager.indexOf('private fun mic(): Flow'), manager.indexOf('fun stop()'));
  const handoff = manager.slice(manager.indexOf('var wakeDetected = false'), manager.indexOf('private class WakeHandoff'));

  assert.match(micCleanup, /rec\.release\(\)[\s\S]*MicrophoneOwnership\.release\(ownership\)/);
  assert.ok(handoff.indexOf('completedWakeJob?.join()') > handoff.indexOf('persian.close()'));
  assert.ok(handoff.indexOf('onDetected(1f)') > handoff.indexOf('completedWakeJob?.join()'));
  assert.ok(announce.indexOf('acknowledgement?.silence()') < announce.indexOf('WakeDiagnostics.janamDone(applicationContext)'));
  assert.ok(announce.indexOf('WakeDiagnostics.janamDone(applicationContext)') < announce.indexOf('PhonePlugin.startNativeSpeechDirect(currentActivity)'));
  assert.doesNotMatch(announce, /activityRequest|ACT_REQ/);
  const acknowledgement = readFileSync(java + 'WakeAcknowledgement.kt', 'utf8');
  assert.match(acknowledgement, /silence\(\)[\s\S]*callback\?\.invoke\(ok\)/);
  const diagnostics = readFileSync(java + 'WakeDiagnostics.kt', 'utf8');
  assert.match(diagnostics, /Looper\.myLooper\(\) == Looper\.getMainLooper\(\)\) showToast\.run\(\) else main\.post\(showToast\)/);
  assert.match(announce, /PhonePlugin\.currentActivity/);
  const directIndex = announce.indexOf('PhonePlugin.startNativeSpeechDirect(currentActivity)');
  assert.ok(directIndex >= 0 && directIndex < announce.indexOf('onDetected?.invoke()'));
  assert.match(announce, /WakeDiagnostics\.error\(applicationContext, "NO_ACT"\)/);

  const direct = phone.slice(phone.indexOf('fun startNativeSpeechDirect(activity: Activity)'), phone.indexOf('init {', phone.indexOf('fun startNativeSpeechDirect(activity: Activity)')));
  assert.match(direct, /Handler\(android\.os\.Looper\.getMainLooper\(\)\)/);
  assert.match(direct, /plugin\.startNativeSpeechDirectOnMain\(liveActivity\)/);
  const starter = phone.slice(phone.indexOf('private fun startNativeSpeechDirectOnMain'), phone.indexOf('@Command\n    fun nativeSpeech'));
  const initializer = phone.slice(phone.indexOf('private fun startNativeSpeechSession'), phone.indexOf('private fun startNativeSpeechDirectOnMain'));
  assert.match(initializer, /cloudAudioConsentAndroid/);
  assert.match(initializer, /RECORD_AUDIO/);
  assert.match(initializer, /nativeSpeech\.start\(requestId, language, pcm\)/);
  assert.match(starter, /startNativeSpeechSession\(id, "fa", null\)/);
  assert.doesNotMatch(starter, /AudioFocus|requestAudioFocus|wakeSpeechAudioFocus/);
  assert.doesNotMatch(phone, /AudioManager\.requestAudioFocus|WakeAudioFocus|wakeSpeechAudioFocus/);
  assert.match(phone, /startNativeSpeechSession\(args\.id, args\.language, pcm\)/);
  assert.match(phone, /pendingNativeSpeechId = null[\s\S]*WakeWordService\.nativeSpeechFinished\(\)[\s\S]*trigger\("native-speech-finished", state\)/);
  assert.match(starter, /pendingNativeSpeechId = id/);

  const poll = phone.slice(phone.indexOf('fun pollWakeWord(invoke: Invoke)'), phone.indexOf('// ── Cross-app floating STOP'));
  assert.match(poll, /res\.put\("nativeSpeech"/);
  assert.match(poll, /put\("seq", seq\)/);
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /engine\.startListening\(intent\)/);
  assert.match(speech, /safeToast\(WakeDiagnostics\.MIC_OPEN_LABEL\)/);
  assert.doesNotMatch(speech, /\[NEX: (?:LISTENING|HEARD|PARTIAL|SPEECH_BEGINNING|END_SPEECH|CANCEL)/);
  assert.match(speech, /if \(Looper\.myLooper\(\) != Looper\.getMainLooper\(\)\)/);
  assert.match(speech, /MicrophoneOwnership\.acquireNative\(\)/);
  assert.match(service, /fun nativeSpeechStarted\(\)[\s\S]*?releaseNativeSpeechPower\(\)/);

  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  const observer = voice.slice(voice.indexOf('onNativeWake: async'), voice.indexOf('vertexSaJson: saJson', voice.indexOf('onNativeWake: async')));
  assert.match(observer, /native\.done !== true/);
  assert.match(observer, /deliverWakeRef\.current\?/);
  assert.match(voice, /addPluginListener\("phone", "native-speech-finished"/);
  assert.match(voice, /nativeWakeResultRef\.current\?\.\(state\)/);
  assert.match(phone, /trigger\("native-speech-finished", state\)/);
  assert.match(speech, /put\("id", requestId\)/);
  assert.doesNotMatch(observer, /startContinuousVoice|nativeSpeech.*action:\s*"start"/);
  assert.doesNotMatch(service, /SpeechRecognizer\.(?:createSpeechRecognizer|isRecognitionAvailable)/);
});

test('voice endpointing uses 1500 ms silence thresholds and minimum speech', () => {
  const policy = readFileSync(java + 'NativeSpeechPolicy.kt', 'utf8');
  assert.match(policy, /COMPLETE_SILENCE_MS = 1500L/);
  assert.match(policy, /POSSIBLY_COMPLETE_SILENCE_MS = 1500L/);
  assert.match(policy, /MINIMUM_INPUT_MS = 1500L/);
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.POSSIBLY_COMPLETE_SILENCE_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, NativeSpeechPolicy\.MINIMUM_INPUT_MS/);
  assert.doesNotMatch(speech, /engine\.speak\(/);
});

test('manual-path STT starts on main, reports mic-open and retains native endpoint/error policy', () => {
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /if \(Looper\.myLooper\(\) != Looper\.getMainLooper\(\)\)/);
  assert.match(speech, /handler\.post \{ start\(requestId, language, pcm\) \}/);
  assert.doesNotMatch(speech, /EXTRA_PREFER_OFFLINE/);
  assert.match(speech, /beginRecognizer\(requestId, pcm\)/);
  assert.match(speech, /LANGUAGE_MODEL_FREE_FORM/);
  assert.match(speech, /safeToast\(WakeDiagnostics\.MIC_OPEN_LABEL\)/);
  assert.match(speech, /ERROR_LANGUAGE_UNAVAILABLE/);
  assert.match(speech, /retryWithoutOfflinePreference\(mine, pcm\)/);
  assert.match(speech, /safeToast\("\[NEX: ERR_\$code \(\$errorName\)\]"\)/);
  const policy = readFileSync(java + 'NativeSpeechPolicy.kt', 'utf8');
  assert.match(policy, /COMPLETE_SILENCE_MS = 1500L/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
  const diag = readFileSync(java + 'WakeDiagnostics.kt', 'utf8');
  assert.ok(diag.includes('JANAM_DONE_LABEL = "[NEX: JANAM_DONE]"'));
  assert.ok(diag.includes('WAKE_LABEL = "[NEX - ۱]'));
  assert.ok(diag.includes('MIC_OPEN_LABEL = "[NEX - ۲]'));
  assert.doesNotMatch(diag, /ACT_REQ|SVC_REQ|HEARD|LISTENING/);
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(voice, /\[NEX: CHAT_SENT\]/);
});
