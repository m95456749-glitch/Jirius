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
  const detectionStart = service.indexOf('onDetected = { _, preRoll ->');
  assert.notEqual(detectionStart, -1, 'wake callback must accept the detection score and PCM pre-roll');
  const detected = service.slice(detectionStart, service.indexOf('// Arrives once the command', detectionStart));
  assert.ok(detected.indexOf('acquireDetectionPower()') >= 0);
  assert.ok(detected.indexOf('acquireDetectionPower()') < detected.indexOf('chime.play(announce)'));
});
test('wake handoff waits for AudioRecord release before notifying recognizer readiness', () => {
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  assert.match(manager, /AudioRecord.READ_BLOCKING/);
  assert.match(manager, /microphoneActive = false[\s\S]*j\?\.cancel\(\)/);
  assert.match(manager, /recorder\?\.stop\(\)[\s\S]*j\?\.cancelAndJoin\(\)/);
  assert.match(manager, /val exitedQuickly = withTimeoutOrNull\(200L\)[\s\S]*if \(!exitedQuickly\) j\?\.join\(\)[\s\S]*completed\(\)/);
  assert.match(manager, /rec\.release\(\)[\s\S]*if \(recorder === rec\) recorder = null/);
  assert.doesNotMatch(manager, /AudioRecord teardown barrier exceeded|wake handoff barrier exceeded/);
  assert.match(service, /old\.awaitReleasedBounded\(200L\)/);
  assert.match(service, /private fun pauseForSpeechInternal\(released:[\s\S]*?old\.awaitReleased \{/);
});
test('forced microphone-release Toast diagnostics are removed', () => {
  assert.doesNotMatch(service, /WakeDiagnostics\.watchdog|به اجبار میکروفن آزاد شد/);
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.doesNotMatch(speech, /safeToast\(|WakeDiagnostics\./);
});
test('all native wake recognizer terminal outcomes request the guarded microphone re-arm', () => {
  const plugin = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  const finish = plugin.slice(plugin.indexOf('onFinish = { state ->'), plugin.indexOf('private fun resolveMap'));
  assert.match(finish, /WakeWordService\.nativeSpeechFinished\(\)[\s\S]*try \{ WakeWordService\.resumeAfterSpeech\(\) \}/);
  assert.match(finish, /Every terminal recognizer outcome/);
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
  const detectionStart = service.indexOf('onDetected = { _, preRoll ->');
  assert.notEqual(detectionStart, -1, 'wake callback must accept the detection score and PCM pre-roll');
  const detected = service.slice(detectionStart, service.indexOf('// Arrives once the command', detectionStart));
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
  assert.match(manager, /throw WakeHandoff\(\)/);
  assert.match(manager, /catch \(_: WakeHandoff\)[\s\S]*?wakeDetected = true[\s\S]*?break/);
  const micReader = manager.slice(manager.indexOf('private fun mic()'), manager.indexOf('fun stop()'));
  assert.match(micReader, /rec\.release\(\)[\s\S]*MicrophoneOwnership\.release\(ownership\)/);
  const handoff = manager.slice(manager.indexOf('if (wakeDetected && isActive)'), manager.indexOf('android.util.Log.i(TAG, "listening")'));
  assert.match(handoff, /completedWakeJob\?\.join\(\)[\s\S]*withContext\(Dispatchers\.Main\) \{ onDetected\(1f, ring\.snapshot\(\)\) \}/);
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

test('janam handoff starts on the main loop immediately after driver release', () => {
  const phone = readFileSync(java + 'PhonePlugin.kt', 'utf8');
  const manager = readFileSync(java + 'WakeWordManager.kt', 'utf8');
  const handoff = manager.slice(manager.indexOf('var wakeDetected = false'), manager.indexOf('private class WakeHandoff'));
  assert.match(handoff, /completedWakeJob\?\.join\(\)/);
  assert.ok(handoff.indexOf('onDetected(1f, ring.snapshot())') > handoff.indexOf('completedWakeJob?.join()'));
  assert.match(manager, /rec\.release\(\)/);
  assert.match(phone, /WakeWordService\.pauseForSpeech \{[\s\S]*?start\.run\(\)/);
  assert.doesNotMatch(phone, /main\.postDelayed\(start,\s*(?:1[0-9]{2,}|[2-9][0-9]{2,})L\)/);
  assert.match(phone, /plugin\.startNativeSpeechDirectOnMain\(liveActivity\)/);
});
test('voice endpointing and HyperOS recognizer retry thresholds are explicit', () => {
  const policy = readFileSync(java + 'NativeSpeechPolicy.kt', 'utf8');
  assert.match(policy, /COMPLETE_SILENCE_MS = 2500L/);
  assert.match(policy, /POSSIBLY_COMPLETE_SILENCE_MS = 1800L/);
  assert.match(policy, /MINIMUM_INPUT_MS = 5000L/);
  assert.match(policy, /RECOGNIZER_BUSY_RETRY_DELAY_MS = 250L/);
  assert.match(policy, /ERROR_AUDIO = 3/);
  assert.match(policy, /ERROR_RECOGNIZER_BUSY = 8/);
  assert.match(policy, /shouldRetryRecognizerStart/);
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /retryRecognizerStart\(mine, pcm, code\)/);
  assert.match(speech, /handler\.postDelayed\([\s\S]*?RECOGNIZER_BUSY_RETRY_DELAY_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.POSSIBLY_COMPLETE_SILENCE_MS/);
  assert.match(speech, /EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, NativeSpeechPolicy\.MINIMUM_INPUT_MS/);
  assert.match(speech, /else NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
});
test('manual-path STT retries audio-busy errors once without dropping the session', () => {
  const speech = readFileSync(java + 'NativeSpeechSession.kt', 'utf8');
  assert.match(speech, /if \(Looper\.myLooper\(\) != Looper\.getMainLooper\(\)\)/);
  assert.match(speech, /handler\.post \{ start\(requestId, language, pcm, followUp\) \}/);
  assert.match(speech, /engine\.startListening\(intent\)/);
  assert.match(speech, /ERROR_AUDIO/);
  assert.match(speech, /retryRecognizerStart\(mine, pcm, code\)/);
  assert.match(speech, /recognizerStartRetryUsed/);
  assert.match(speech, /RECOGNIZER_BUSY_RETRY_DELAY_MS/);
  assert.doesNotMatch(speech, /EXTRA_PREFER_OFFLINE/);
});

test('poll_wake_word response serializes nativeHandoff so JS receives the native handoff flag', () => {
  const models = readFileSync('jarvis-studio-gui/src-tauri/tauri-plugin-phone/src/models.rs', 'utf8');
  const desktop = readFileSync('jarvis-studio-gui/src-tauri/tauri-plugin-phone/src/desktop.rs', 'utf8');
  const struct = models.slice(models.indexOf('pub struct WakeStateResponse'));
  const body = struct.slice(0, struct.indexOf('\n}\n'));
  assert.match(body, /rename = "nativeHandoff"/);
  assert.match(body, /pub native_handoff: Option<bool>/);
  assert.match(desktop, /native_speech: None, native_handoff: None \}/);
});
