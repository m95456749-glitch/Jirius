import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const service = readFileSync(resolve(root, 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/java/WakeWordService.kt'), 'utf8');
const plugin = readFileSync(resolve(root, 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/java/PhonePlugin.kt'), 'utf8');
const js = readFileSync(resolve(root, 'jarvis-studio-gui/src/brain/platform/wakeword.ts'), 'utf8');

test('native diagnostic Toast is application-context, main-looper, fire-and-forget and guarded', () => {
  assert.match(service, /Handler\(android\.os\.Looper\.getMainLooper\(\)\)\.post/);
  assert.match(service, /Toast\.makeText\(service\.applicationContext/);
  assert.match(service, /if \(!DEBUG_WAKE_TOASTS\) return/);
  assert.match(service, /catch \(_:\s*Throwable\)/);
  assert.doesNotMatch(service.match(/fun debugWakeToast\(text: String\) \{([\s\S]*?)\n        \}/)?.[1] ?? '', /invoke\(|trigger\(|await /);
  for (const stage of ['DETECTED', 'CAPTURE_END', 'PREROLL_OFFER']) assert.ok(service.includes(stage), stage);
  assert.ok(plugin.includes('debugPluginPoll(seq)'));
  assert.ok(plugin.includes('debugPluginClip(seq, preRoll != null)'));
});

test('native repeated polls only log; Toast happens on trace entry or clip-state change', () => {
  const method = service.match(/fun debugPluginPoll\(seq: Int\) \{([\s\S]*?)\n        \}/)?.[1] ?? '';
  assert.match(method, /debugWakeTrace\("PLUGIN_POLL"/);
  assert.match(method, /if \(first\) debugWakeToast/);
  const clip = service.match(/fun debugPluginClip\(seq: Int, attached: Boolean\) \{([\s\S]*?)\n        \}/)?.[1] ?? '';
  assert.match(clip, /prior != attached/);
  assert.match(clip, /if \(pluginPollTrace\.get\(\) != seq \|\| prior != attached\)/);
});

test('JS logs trace id and elapsed timeout, cleanup and rearm without transcript/audio payloads', () => {
  for (const token of ['JS_POLL', 'CLIP_WAIT_START', 'CLIP_TIMEOUT', 'waitedMs=', 'STT_START', 'STT_RESULT', 'COMMAND', 'CLEANUP', 'REARM_SCHEDULED', 'REARM_EXECUTED']) {
    assert.ok(js.includes(token), token);
  }
  assert.match(js, /CLIP_TIMEOUT.*waitedMs=.*timeoutMs=/s);
  assert.match(js, /emitWakeDiagnosticToast\(text:[\s\S]*?catch/);
});
