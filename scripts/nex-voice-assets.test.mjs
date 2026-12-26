import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
const native = 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/java/';
test('bundled acknowledgement is the verified Dilara PCM asset, not the old substitute', () => {
  const wav = readFileSync(new URL('jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/res/raw/janam.wav', root));
  assert.equal(createHash('sha256').update(wav).digest('hex'), 'efb4b8369a96ca03154c8a30c3adda5885971866d8705550334e0a3476e6c02a');
  assert.equal(wav.toString('ascii',0,4), 'RIFF');
  assert.equal(wav.toString('ascii',8,12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.ok(wav.length < 30000);
});
test('wake uses completion-driven local playback and never initializes Android System TTS', () => {
  assert.match(read(native+'WakeAcknowledgement.kt'), /setOnCompletionListener/);
  assert.match(read(native+'WakeAcknowledgement.kt'), /R\.raw\.janam/);
  assert.doesNotMatch(read(native+'PhonePlugin.kt'), /TextToSpeech\s*\(/);
  assert.match(read(native+'PhonePlugin.kt'), /WakeAcknowledgement\(activity, R\.raw\.janam\)/);
  assert.match(read(native+'WakeWordService.kt'), /WakeAcknowledgement\(applicationContext, R\.raw\.janam\)/);
  assert.doesNotMatch(read(native+'WakeWordService.kt'), /TextToSpeech|playWakeCue|\.speak\(/);
  assert.match(read(native+'WakeAcknowledgement.kt'), /openRawResourceFd/);
  assert.doesNotMatch(read(native+'WakeAcknowledgement.kt'), /TextToSpeech|assets\.openFd|\.speak\(/);
  assert.doesNotMatch(read(native+'PhonePlugin.kt'), /engine\.speak\(/);
});
test('speech and wake audio never request or abandon global audio focus', () => {
  const backend = read(native+'AndroidSpeechAudioBackend.kt');
  assert.match(read(native+'AndroidPcmAudioSink.kt'), /setUsage\(usage\)/);
  assert.match(read(native+'AndroidPcmAudioSink.kt'), /AudioAttributes\.USAGE_ASSISTANT/);
  assert.doesNotMatch(backend, /AudioFocusRequest|audio\.requestAudioFocus|audio\.abandonAudioFocus/);
  const acknowledgement = read(native+'WakeAcknowledgement.kt');
  assert.match(acknowledgement, /setUsage\(AudioAttributes\.USAGE_ASSISTANT\)/);
  assert.doesNotMatch(acknowledgement, /requestAudioFocus|abandonAudioFocus/);
});
test('wake microphone requests optional hardware processing and releases effects', () => {
  const source = read(native+'WakeWordManager.kt');
  for (const word of ['AudioSource.VOICE_RECOGNITION','NoiseSuppressor.isAvailable','AutomaticGainControl.isAvailable','effects?.release()','maskPlayback = acknowledging()']) assert.ok(source.includes(word));
});
test('lockscreen surfacing never dismisses secure keyguard', () => {
  const source = read('jarvis-studio-gui/src-tauri/gen/android/app/src/main/java/com/arvo/app/MainActivity.kt');
  assert.match(source,/setShowWhenLocked\(true\)/);
  assert.match(source,/setTurnScreenOn\(true\)/);
  assert.match(source,/FLAG_SECURE/);
  assert.doesNotMatch(source,/requestDismissKeyguard|FLAG_DISMISS_KEYGUARD/);
});

test('one subtle haptic is tied to actual janam playback in both wake paths', () => {
  const ack = read(native+'WakeAcknowledgement.kt');
  assert.equal((ack.match(/WakeHaptics\.pulse\(context\)/g) || []).length, 1);
  assert.ok(ack.indexOf('audio.start()') < ack.indexOf('WakeHaptics.pulse(context)'));
  const haptic = read(native+'WakeHaptics.kt');
  assert.match(haptic, /DURATION_MS = 45L/);
  assert.match(haptic, /AMPLITUDE = 35/);
  assert.match(haptic, /HAPTIC_FEEDBACK_ENABLED/);
  assert.match(haptic, /hasVibrator/);
});
