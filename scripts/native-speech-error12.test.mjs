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

test('janam handover starts SpeechRecognizer from the main looper with the Persian policy', () => {
  const start = service.slice(
    service.indexOf('private fun startWakeNativeSpeech'),
    service.indexOf('/** UI-only accelerator'),
  );
  assert.match(start, /Handler\(android\.os\.Looper\.getMainLooper\(\)\)\.post \{ startWakeNativeSpeech\(seq, attempt\) \}/);
  assert.match(start, /session\.start\(WakeNativeSpeechPolicy\.sessionId\(seq\), WakeNativeSpeechPolicy\.LANGUAGE, null\)/);
  assert.match(service, /WakeDiagnostics\.wake\(applicationContext\)/);
});
