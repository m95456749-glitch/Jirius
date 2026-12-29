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
  const toastGuard = service.match(/fun debugWakeToast\(text: String\) \{([\s\S]*?)\n        \}/)?.[1] ?? '';
  assert.ok(toastGuard.includes('if (!DEBUG_WAKE_TOASTS || text.startsWith("[WAKE PROBE]") || text.startsWith("[WAKE ACK]")) return'));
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

test('JS logs trace id and elapsed timeout, finalizes native turns without competing rearm diagnostics or transcript/audio payloads', () => {
  for (const token of ['JS_POLL', 'CLIP_WAIT_START', 'CLIP_TIMEOUT', 'waitedMs=', 'STT_START', 'STT_RESULT', 'COMMAND', 'CLEANUP']) {
    assert.ok(js.includes(token), token);
  }
  assert.match(js, /CLIP_TIMEOUT.*waitedMs=.*timeoutMs=/s);
  const onWakeStart = js.indexOf('private async onWake(');
  const onWake = js.slice(onWakeStart, js.indexOf('private transcribeBlob(', onWakeStart));
  assert.match(onWake, /action: "turn_complete", seq: diagnosticTraceId/);
  assert.doesNotMatch(onWake, /REARM_SCHEDULED|REARM_EXECUTED/);
  assert.match(js, /emitWakeDiagnosticToast\(text:[\s\S]*?catch/);
  const trace = js.match(/private trace\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.doesNotMatch(trace, /transcript|base64|audio/i);
  assert.doesNotMatch(js.match(/private nativeAck\([\s\S]*?\n  \}/)?.[0] ?? '', /transcript|base64|audio/i);
});

test('native service remains the owner and source of scheduled/executed rearm diagnostics', () => {
  assert.match(service, /debugWakeTrace\("REARM_SCHEDULED"/);
  assert.match(service, /debugWakeTrace\("REARM_EXECUTED"/);
});

test('single control ACK is fire-and-forget immediately before production poll; resolved ACK remains after await', () => {
  const from = js.indexOf('private async pollOnce(): Promise<void> {');
  const to = js.indexOf('private async onWake(', from);
  const poll = js.slice(from, to);
  assert.match(poll, /if \(!this\.controlAckSent\)[\s\S]*?this\.nativeAck\([^;]*ACK_CONTROL_BEFORE_POLL[^;]*\);[\s\S]*?await invoke\("plugin:phone\|poll_wake_word"\)/);
  assert.match(poll, /await invoke\("plugin:phone\|poll_wake_word"\)[\s\S]*?this\.nativeAck\([^;]*JS_POLL_RESOLVED/);
  assert.equal((poll.match(/ACK_CONTROL_BEFORE_POLL/g) ?? []).length, 1);
  const control = poll.slice(poll.indexOf('ACK_CONTROL_BEFORE_POLL'), poll.indexOf('await invoke("plugin:phone|poll_wake_word")'));
  assert.doesNotMatch(control, /await /);
  assert.doesNotMatch(control, /poll_wake_word|start_wake_word/);
  assert.match(control, /attempt=\$\{pollAttemptId\}/);
  assert.match(poll, /const pollAttemptId = \+\+this\.pollAttemptId/);
  assert.match(poll, /if \(!this\.controlAckSent\)[\s\S]*?this\.controlAckSent = true/);
  assert.match(poll, /nativePollAcks\.has\(ackKey\)[\s\S]*?JS_POLL_RESOLVED/);
});

test('JS-to-native ACK command name is registered end-to-end and its failure is swallowed', () => {
  const build = readFileSync(resolve(root, 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/build.rs'), 'utf8');
  const mobile = readFileSync(resolve(root, 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/src/mobile.rs'), 'utf8');
  const commands = readFileSync(resolve(root, 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/src/commands.rs'), 'utf8');
  const lib = readFileSync(resolve(root, 'jarvis-studio-gui/src-tauri/tauri-plugin-phone/src/lib.rs'), 'utf8');
  assert.match(build, /"wake_debug_trace"/);
  assert.match(mobile, /"wakeDebugTrace"/);
  assert.match(commands, /wake_debug_trace\(trace: String, stage: String, detail: String\)/);
  assert.match(lib, /commands::wake_debug_trace/);
  assert.match(plugin, /fun wakeDebugTrace\(invoke: Invoke\)/);
  assert.match(js, /plugin:phone\|wake_debug_trace/);
  const helper = js.match(/private nativeAck\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.match(helper, /void invoke\([\s\S]*?\.catch\(\(\) => \{\}\)/);
  assert.doesNotMatch(helper, /await /);
  assert.doesNotMatch(helper, /base64|transcript|audio/i);
});
