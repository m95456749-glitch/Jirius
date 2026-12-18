import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const java = 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/java/';
const session = readFileSync(`${java}NativeSpeechSession.kt`, 'utf8');
const service = readFileSync(`${java}WakeWordService.kt`, 'utf8');

test('Persian native STT uses standard online-capable fa-IR recognition, never offline-only', () => {
  assert.doesNotMatch(session, /EXTRA_PREFER_OFFLINE/);
  assert.doesNotMatch(service, /EXTRA_PREFER_OFFLINE/);
  assert.match(session, /EXTRA_LANGUAGE_MODEL, RecognizerIntent\.LANGUAGE_MODEL_FREE_FORM/);
  assert.match(session, /EXTRA_LANGUAGE, NativeSpeechPolicy\.locale\(language\)/);
  assert.match(
    readFileSync(`${java}NativeSpeechPolicy.kt`, 'utf8'),
    /fun locale\(language: String\) = if \(language == "en"\) "en-US" else "fa-IR"/,
  );
});

test('ERROR_LANGUAGE_UNAVAILABLE is logged and cleanly retried once without a fatal UI error', () => {
  assert.match(session, /code == SpeechRecognizer\.ERROR_LANGUAGE_UNAVAILABLE/);
  assert.match(session, /!languageUnavailableRetryUsed/);
  assert.match(session, /STT_LANGUAGE_UNAVAILABLE: 12/);
  assert.match(session, /retryWithoutOfflinePreference\(mine, pcm\)/);
  assert.match(session, /val old = recognizer; recognizer = null[\s\S]*old\?\.cancel\(\)[\s\S]*old\?\.destroy\(\)/);
  assert.match(session, /pipe\?\.forEach \{ try \{ it\.close\(\) \} catch \(_\: Exception\) \{\} \}; pipe = null/);
  assert.match(session, /beginRecognizer\(mine, pcm\)/);
  assert.match(session, /finish\(if \(code == SpeechRecognizer\.ERROR_LANGUAGE_UNAVAILABLE\) ""/);
});

test('janam hands off to the same Activity-backed PhonePlugin.nativeSpeech command as the manual mic', () => {
  const manager = readFileSync(`${java}WakeWordManager.kt`, 'utf8');
  const phone = readFileSync(`${java}PhonePlugin.kt`, 'utf8');
  const detected = service.slice(service.indexOf('val announce: (Boolean) -> Unit'), service.indexOf('recycleHandler.postAtFrontOfQueue'));
  const command = phone.slice(phone.indexOf('fun nativeSpeech(invoke: Invoke)'), phone.indexOf('fun getDeviceStats(invoke: Invoke)'));
  const micCleanup = manager.slice(manager.indexOf('private fun mic(): Flow'), manager.indexOf('fun stop()'));
  const wakeCleanup = manager.slice(manager.indexOf('var wakeDetected = false'), manager.indexOf('private class WakeHandoff'));
  assert.match(micCleanup, /rec\.release\(\)[\s\S]*?MicrophoneOwnership\.release\(ownership\)/);
  assert.ok(wakeCleanup.indexOf('completedWakeJob?.join()') > wakeCleanup.indexOf('persian.close()'));
  assert.ok(wakeCleanup.indexOf('onDetected(1f)') > wakeCleanup.indexOf('completedWakeJob?.join()'));
  assert.match(detected, /onDetected\?\.invoke\(\)/);
  assert.doesNotMatch(detected, /startWakeNativeSpeech\(/);
  assert.match(command, /Handler\(android\.os\.Looper\.getMainLooper\(\)\)\.post \{/);
  assert.match(command, /WakeWordService\.setCaptureActive\(true\)/);
  assert.match(command, /nativeSpeech\.start\(args\.id, args\.language, pcm\)/);
  assert.match(session, /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
  assert.match(readFileSync(`${java}NativeSpeechPolicy.kt`, 'utf8'), /COMPLETE_SILENCE_MS = 600L/);
  assert.match(service, /WakeDiagnostics\.janamDone\(applicationContext\)/);
});
