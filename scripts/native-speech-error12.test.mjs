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
  assert.match(session, /SpeechRecognizer\.ERROR_LANGUAGE_UNAVAILABLE -> "LANG_UNAVAILABLE"/);
  assert.match(session, /if \(lastPartialText\.isNotBlank\(\)\)[\s\S]*text = lastPartialText[\s\S]*finish\(""\)/);
  assert.match(session, /safeToast\("\[NEX: ERR_\$code \(\$errorName\)\]"\)[\s\S]*finish\(errorName\)/);
  assert.match(session, /handler\.postDelayed\(postSpeechWatchdog!!, NativeSpeechPolicy\.POST_SPEECH_WATCHDOG_MS\)/);
  assert.match(readFileSync(`${java}NativeSpeechPolicy.kt`, 'utf8'), /POST_SPEECH_WATCHDOG_MS = 5000L/);
  assert.match(session, /stopListening\(\)/);
  assert.match(session, /EXTRA_PARTIAL_RESULTS, true/);
});

test('onEndOfSpeech keeps a 500ms tail window and finalizes the newest partial at expiry', () => {
  assert.match(session, /private var speechEndGraceRunnable: Runnable\? = null/);
  assert.match(session, /onEndOfSpeech\(\)[\s\S]*removeCallbacks\(partialFinalizeRunnable\)[\s\S]*speechEndGraceRunnable = Runnable[\s\S]*current\(\) && lastPartialText\.isNotBlank\(\)[\s\S]*text = lastPartialText[\s\S]*finish\(""\)[\s\S]*postDelayed\(speechEndGraceRunnable!!, 500L\)/);
  assert.match(session, /onPartialResults\(results: Bundle\?\)[\s\S]*lastPartialText = partialText/);
  assert.match(session, /onResults\(results: Bundle\?\)[\s\S]*speechEndGraceRunnable\?\.let\(handler::removeCallbacks\)[\s\S]*RESULTS_RECOGNITION/);
  assert.match(session, /handler\.postDelayed\(partialFinalizeRunnable, 1_200L\)/);
});

test('TTS completion resumes the native wake service, and ending silent foreground capture releases its lease', () => {
  const phone = readFileSync(`${java}PhonePlugin.kt`, 'utf8');
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(phone, /speechAudioSession\?\.end\(\)[\s\S]*WakeWordService\.resumeAfterSpeech\(\)/);
  assert.match(voice, /continuousRef\.current && silent && !chain[\s\S]*setVoiceCaptureLease\(false\)/);
});

test('Google SpeechRecognizer capture is stopped, cancelled and destroyed on the main looper at finish', () => {
  assert.match(session, /private fun dispose\(\)[\s\S]*Looper\.myLooper\(\) == Looper\.getMainLooper\(\)/);
  assert.match(session, /val old = recognizer; recognizer = null[\s\S]*old\?\.stopListening\(\)[\s\S]*old\?\.cancel\(\)[\s\S]*old\?\.destroy\(\)/);
  assert.match(session, /override fun onResults\(results: Bundle\?\)[\s\S]*finish\(""\)/);
});

test('TTS completion waits for AudioTrack playback head to drain before native re-arm', () => {
  const player = readFileSync(`${java}PcmSpeechPlayer.kt`, 'utf8');
  assert.match(player, /while \(!stopped && sink\.playbackHeadFrames\(\) < writtenFrames\)/);
  assert.ok(player.indexOf('sink.playbackHeadFrames() < writtenFrames') < player.indexOf('onComplete(failure)'));
});

test('native final transcript is pushed directly to chat and also emitted at app level', () => {
  const phone = readFileSync(`${java}PhonePlugin.kt`, 'utf8');
  const voice = readFileSync('jarvis-studio-gui/src/hooks/brain/useVoice.js', 'utf8');
  assert.match(phone, /trigger\("native-speech-result", payload\)/);
  assert.match(phone, /put\("id", sessionId\)/);
  assert.match(phone, /CustomEvent\('native-speech-result'/);
  assert.match(phone, /id:\$quotedId/);
  assert.match(phone, /\[NEX: EMIT_TO_JS\]/);
  assert.match(voice, /addPluginListener\("phone", "native-speech-result"/);
  assert.match(voice, /window\.addEventListener\("native-speech-result"/);
  assert.match(voice, /busyRef\.current = false[\s\S]*listeningRef\.current = false[\s\S]*listenStartingRef\.current = false[\s\S]*await sendMessage\(text\)/);
  assert.match(voice, /\[NEX: CHAT_SENT\]/);
});

test('partial STT text auto-finalizes after a quiet debounce and wins over empty/error callbacks', () => {
  assert.match(session, /private val partialFinalizeRunnable = Runnable \{[\s\S]*lastPartialText\.isNotBlank\(\) && !done[\s\S]*STT_PARTIAL_DEBOUNCE_AUTO_FINISH[\s\S]*stopListening\(\)[\s\S]*finish\(""\)/);
  assert.match(session, /handler\.postDelayed\(partialFinalizeRunnable, 1_200L\)/);
  assert.match(session, /onPartialResults\(results: Bundle\?\)[\s\S]*firstOrNull\(\)\?\.trim\(\)\.orEmpty\(\)[\s\S]*removeCallbacks\(partialFinalizeRunnable\)/);
  assert.match(session, /onResults\(results: Bundle\?\)[\s\S]*removeCallbacks\(partialFinalizeRunnable\)[\s\S]*ifBlank \{ lastPartialText \}[\s\S]*finish\(""\)/);
  assert.match(session, /onError\(code: Int\)[\s\S]*removeCallbacks\(partialFinalizeRunnable\)[\s\S]*if \(lastPartialText\.isNotBlank\(\)\)[\s\S]*finish\(""\)/);
  assert.match(session, /private fun dispose\(\)[\s\S]*removeCallbacks\(partialFinalizeRunnable\)/);
});

test('janam starts the native Activity recognizer directly, with JS limited to polling the result', () => {
  const manager = readFileSync(`${java}WakeWordManager.kt`, 'utf8');
  const phone = readFileSync(`${java}PhonePlugin.kt`, 'utf8');
  const detected = service.slice(service.indexOf('val announce: (Boolean) -> Unit'), service.indexOf('recycleHandler.postAtFrontOfQueue'));
  const direct = phone.slice(phone.indexOf('fun startNativeSpeechDirect(activity: Activity)'), phone.indexOf('init {', phone.indexOf('fun startNativeSpeechDirect(activity: Activity)')));
  const start = phone.slice(phone.indexOf('private fun startNativeSpeechDirectOnMain'), phone.indexOf('fun nativeSpeech(invoke: Invoke)'));
  const initializer = phone.slice(phone.indexOf('private fun startNativeSpeechSession'), phone.indexOf('private fun startNativeSpeechDirectOnMain'));
  const micCleanup = manager.slice(manager.indexOf('private fun mic(): Flow'), manager.indexOf('fun stop()'));
  const wakeCleanup = manager.slice(manager.indexOf('var wakeDetected = false'), manager.indexOf('private class WakeHandoff'));
  assert.match(micCleanup, /rec\.release\(\)[\s\S]*?MicrophoneOwnership\.release\(ownership\)/);
  assert.ok(wakeCleanup.indexOf('completedWakeJob?.join()') > wakeCleanup.indexOf('persian.close()'));
  assert.ok(wakeCleanup.indexOf('onDetected(1f)') > wakeCleanup.indexOf('completedWakeJob?.join()'));
  assert.ok(detected.indexOf('WakeDiagnostics.janamDone(applicationContext)') < detected.indexOf('PhonePlugin.startNativeSpeechDirect(currentActivity)'));
  assert.match(detected, /PhonePlugin\.currentActivity/);
  assert.match(detected, /PhonePlugin\.startNativeSpeechDirect\(currentActivity\)/);
  assert.match(direct, /Handler\(android\.os\.Looper\.getMainLooper\(\)\)/);
  assert.match(initializer, /cloudAudioConsentAndroid/);
  assert.match(initializer, /RECORD_AUDIO/);
  assert.match(initializer, /nativeSpeech\.start\(requestId, language, pcm\)/);
  assert.match(start, /startNativeSpeechSession\(id, "fa", null\)/);
  assert.match(phone, /startNativeSpeechSession\(args\.id, args\.language, pcm\)/);
  assert.match(phone, /res\.put\("nativeSpeech"/);
  assert.doesNotMatch(service, /SpeechRecognizer\.(?:createSpeechRecognizer|isRecognitionAvailable)/);
  assert.match(session, /engine\.startListening\(intent\)/);
  assert.doesNotMatch(session, /\[NEX: (?:LISTENING|HEARD|PARTIAL|SPEECH_BEGINNING|END_SPEECH|CANCEL)/);
  assert.match(session, /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, NativeSpeechPolicy\.COMPLETE_SILENCE_MS/);
  assert.match(readFileSync(`${java}NativeSpeechPolicy.kt`, 'utf8'), /COMPLETE_SILENCE_MS = 1500L/);
  assert.match(service, /WakeDiagnostics\.janamDone\(applicationContext\)/);
});
