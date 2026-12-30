/* Wake → chat → TTS → rearm, through the real useVoice and the real WakeWordListener.
 * Mocked (external to this seam): STT/recogniser, mic recorder, the assistant request
 * and TTS playback (controlled deferred promises), and the NATIVE service. The native
 * stand-in (FakeNative) applies the same turn/lease/rearm rules as WakeWordService.kt
 * (WakeTurnState.complete/claimRearm/releaseDeferredLease and setCaptureLease) and logs
 * every transition, so the test observes rearm only through the real JS→native calls. */
import { createElement, useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => Object.assign(() => {}, { unregister: async () => {} })) }));
const captured = vi.hoisted(() => ({ wake: null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../../brain/platform/wakeword", async (importOriginal) => ({
  ...(await importOriginal()),
  syncWakeWord: (opts) => { captured.wake = opts; },
}));
vi.mock("../../../brain/platform/cloudAudioConsent", () => ({
  requireCloudAudioReady: vi.fn(async () => "groq"),
  getCloudAudioProvider: vi.fn(async () => "groq"),
  CLOUD_AUDIO_SETTINGS_CHANGED: "arvo-cloud-audio-settings-changed",
}));
vi.mock("../../../brain/platform/sttProviderSelector", () => ({
  loadSttSelection: vi.fn(async () => ({ provider: "groq", experimentalEnabled: true })),
  selectSttProvider: () => "groq",
}));
vi.mock("../../../brain/platform", () => ({
  ensureMicrophonePermission: vi.fn(async () => ({ ok: true })),
  closeAssist: vi.fn(async () => false),
  pollAssist: vi.fn(async () => ({ pressed: false, compact: false })),
}));
vi.mock("../../../brain/platform/webspeech", () => ({
  webSpeechTTS: { stop: vi.fn(), speak: vi.fn(async () => {}) },
  speakNativeLocal: vi.fn(async () => {}),
  stopTtsForCapture: vi.fn(async () => true),
  prewarmEdgeSpeech: vi.fn(),
}));
vi.mock("../../../brain/platform/bargeIn", () => ({
  BargeInCapture: class { triggered = false; async start() {} cancel() {} },
}));
vi.mock("../storage", () => ({ saveStored: vi.fn() }));
vi.mock("../../../brain/platform/voskOffline", () => ({
  transcribeVoskOffline: vi.fn(async () => ""), releaseVoskOffline: vi.fn(),
}));
const stt = vi.hoisted(() => ({ text: "نکس باز کن تنظیمات", transcribed: 0, mic: null }));
vi.mock("../../../brain/platform/stt", async (actual) => ({
  ...(await actual()),
  transcribe: vi.fn(async () => { stt.transcribed++; return stt.text; }),
  MicRecorder: class {
    async start() { stt.mic = this; this.starts = (this.starts || 0) + 1; }
    onSpeechEnd(done, noSpeechMs) { this.done = done; this.noSpeechMs = noSpeechMs; }
    async stop() { return new Blob(["audio"]); }
    cancel() {} async release() {}
  },
}));
vi.mock("../../../brain/platform/nativeSpeech", () => ({
  authorizeNativeSpeech: vi.fn(async () => {}),
  NativeAudioMicRecorder: class {
    async start(options) { stt.mic = this; this.onReady = options?.onReady; options?.onReady?.(); }
    onSpeechEnd(done, noSpeechMs) { this.done = done; this.noSpeechMs = noSpeechMs; }
    async stop() { return Object.assign(new Blob(["audio/wav"]), { audioRecordCapture: true }); }
    async cancel() {} async release() {}
  },
  transcribeNativeAudio: vi.fn(async () => ""),
  NativeMicRecorder: class { async start() {} onSpeechEnd() {} async stop() { return new Blob([]); } cancel() {} async release() {} },
}));

const WAV = btoa("RIFFxxxxWAVEfmt " + "A".repeat(64)); // a valid RIFF/WAVE header
const { useVoice } = await import("../useVoice");
const { ensureMicrophonePermission } = await import("../../../brain/platform");
const { WakeWordListener } = await import("../../../brain/platform/wakeword");

// ── FakeNative: WakeWordService.kt turn/lease/rearm rules, JS-observable only ──────────
class FakeNative {
  constructor() { this.log = []; this.reset(); }
  reset() {
    this.captureActive = false; this.paused = false; this.stoppedByUser = false;
    this.turn = null; // { seq, terminal, deferRearm, rearmed, received }
    this.pending = false; this.clipReady = false; this.pollsToClip = 0; this.wakeUsed = new Set();
    this.lastPreRoll = null;
  }
  /** Native can detect a new wake only when the mic is not paused and no turn is in flight. */
  get armed() { return !this.paused && !this.stoppedByUser && (!this.turn || this.turn.terminal); }
  note(event) { this.log.push(event); }
  /** Detection (only possible while armed). Missing for `pollsToClip` polls, then Attached. */
  detect(seq, { pollsToClip = 2 } = {}) {
    if (this.paused || this.stoppedByUser) { this.note(`detect-ignored seq=${seq} paused=${this.paused}`); return false; }
    this.turn = { seq, terminal: false, deferRearm: false, rearmed: false, received: false };
    this.pending = true; this.clipReady = false; this.pollsToClip = pollsToClip;
    this.note(`detect seq=${seq}`);
    return true;
  }
  poll() {
    if (this.pending && this.pollsToClip > 0) this.pollsToClip--;
    else if (this.pending && this.turn && !this.turn.terminal) this.clipReady = true;
    const seq = this.turn?.seq ?? 0;
    const attached = this.pending && this.clipReady && this.turn && !this.turn.terminal;
    return {
      seq, listening: !this.paused, pending: this.pending, nativeHandoff: true,
      stoppedByUser: this.stoppedByUser, pausedForSpeech: this.paused,
      ...(attached ? { preRoll: WAV, speech: true } : {}),
    };
  }
  ack(seq) { // clip_received: sequence-scoped receipt
    const ok = Boolean(this.turn && this.turn.seq === seq && !this.turn.terminal && this.clipReady);
    if (ok) this.turn.received = true;
    this.note(`clip_received seq=${seq} ok=${ok}`);
    return { ok };
  }
  complete(seq, outcome, deferRearm) { // completeWakeTurn
    const t = this.turn;
    if (!t || t.seq !== seq || t.terminal) { this.note(`turn_complete seq=${seq} STALE`); return { ok: false }; }
    t.terminal = true; t.deferRearm = Boolean(deferRearm) && !this.stoppedByUser;
    this.pending = false; this.clipReady = false;
    this.note(`turn_complete seq=${seq} outcome=${outcome} deferRearm=${t.deferRearm}`);
    if (this.stoppedByUser || !t.deferRearm) this.setCaptureLease(false);
    else this.captureActive = true; // Kotlin: keep the existing capture lease for its explicit release
    return { ok: true };
  }
  setCaptureLease(active) { // setCaptureLease(active)
    this.captureActive = active;
    if (active) { this.paused = true; this.note("lease on → paused"); return; }
    const t = this.turn;
    if (t && !t.terminal) { this.note("lease off while turn active → held (no rearm)"); return; }
    if (t) {
      const claimed = (!t.deferRearm && !t.rearmed) ? (t.rearmed = true) : (t.deferRearm && !t.rearmed ? ((t.deferRearm = false), (t.rearmed = true)) : false);
      if (!claimed) { this.note("lease off: no rearm owned (already rearmed)"); return; }
    }
    this.paused = false;
    this.note("lease off → REARMED");
  }
  handle(command, args) {
    if (command === "plugin:phone|poll_wake_word") {
      if (args?.action === "clip_received") return this.ack(args.seq);
      if (args?.action === "turn_complete") return this.complete(args.seq, args.outcome, args.deferRearm);
      if (args?.action) return { ok: true };
      return this.poll();
    }
    if (command === "plugin:phone|start_wake_word") {
      if (typeof args?.captureActive === "boolean") this.setCaptureLease(args.captureActive);
      else { this.stoppedByUser = false; this.note("start_wake_word (boot)"); }
      return { ok: true, summary: "fake" };
    }
    if (command === "plugin:phone|stop_wake_word") { this.note("stop_wake_word"); return { ok: true }; }
    if (command === "plugin:phone|companion") return { tier: "normal" };
    if (command === "plugin:phone|native_speech") return { ok: true };
    return {};
  }
}
const native = new FakeNative();
bridge.invoke.mockImplementation(async (command, args) => native.handle(command, args));

// ── harness ───────────────────────────────────────────────────────────────────────────
let voice; let props; let renderer; let sent; let assistant; let assistantFail; let refuseNext = false;
function App(input) { const value = useVoice(input); useEffect(() => { voice = value; }); return null; }
const advance = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(async () => {
  vi.useFakeTimers();
  native.reset(); native.log = [];
  stt.transcribed = 0; stt.text = "نکس باز کن تنظیمات"; stt.mic = null;
  captured.wake = null;
  bridge.invoke.mockClear();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
  vi.stubGlobal("navigator", { userAgent: "Android", vibrate: vi.fn() });
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  sent = []; assistant = null; assistantFail = null; refuseNext = false;
  vi.mocked(ensureMicrophonePermission).mockReset().mockResolvedValue({ ok: true });
  const voiceMarksRef = { current: null };
  props = {
    stored: { groqKey: "gsk_test", language: "fa", tts: "edge" },
    setStored: vi.fn(), secretsReady: true, setStatus: vi.fn(),
    busyRef: { current: false }, brainRef: { current: {} },
    listeningRef: { current: false }, listenStartingRef: { current: false },
    voiceMarksRef, turnAbortRef: { current: null },
    sendMessage: vi.fn(async (text) => {
      if (refuseNext) { refuseNext = false; return false; } // chat busy: nothing accepted
      sent.push(text);
      // The assistant reply + TTS playback is external: held until the test releases it.
      await new Promise((resolve, reject) => { assistant = resolve; assistantFail = reject; });
    }),
    pushWarning: vi.fn(), warmUp: vi.fn(),
  };
  await act(async () => { renderer = create(createElement(App, props)); });
  // The real useVoice hands its wake options over once STT settings are loaded.
  for (let i = 0; i < 20 && !captured.wake; i++) await act(async () => { await Promise.resolve(); });
  expect(captured.wake).toBeTruthy();
  wakeListener = new WakeWordListener(captured.wake);
  wakeListener.start();
  await advance(200);
});
let wakeListener;
afterEach(async () => {
  wakeListener?.stop();
  await act(async () => renderer?.unmount());
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks();
});

/** Advance fake time in small steps until `cond` holds (bounded; no wall-clock sleeps). */
async function until(cond, maxSteps = 120) {
  for (let i = 0; i < maxSteps; i++) {
    if (cond()) return true;
    await advance(250);
  }
  return cond();
}
const count = (events, pattern) => events.filter((e) => pattern.test(e)).length;

/**
 * One wake conversation, end to end. `fail`: the assistant/TTS settles as an error
 * (rethrown in voice mode by useChatTurns). The assistant stays pending for `holdMs`
 * with repeated Attached polls, so an early rearm or duplicate dispatch would show up.
 */
async function runTurn(seq, { fail = false, holdMs = 3000 } = {}) {
  expect(native.armed, `seq ${seq}: a wake may only arrive after the previous rearm`).toBe(true);
  const sttBefore = stt.transcribed, sentBefore = sent.length, logBefore = native.log.length;
  expect(native.detect(seq)).toBe(true);
  expect(await until(() => sent.length === sentBefore + 1), `seq ${seq}: command reaches chat`).toBe(true);
  for (let t = 0; t < holdMs; t += 350) await advance(350);
  // Assistant + TTS still pending: no duplicate STT/chat, no early rearm.
  expect(stt.transcribed - sttBefore, `seq ${seq}: one Blob/STT attempt`).toBe(1);
  expect(sent.length - sentBefore, `seq ${seq}: one chat delivery`).toBe(1);
  expect(native.paused, `seq ${seq}: paused during assistant/TTS`).toBe(true);
  expect(native.armed, `seq ${seq}: not rearmed during assistant/TTS`).toBe(false);
  expect(count(native.log.slice(logBefore), /REARMED/), `seq ${seq}: no early rearm`).toBe(0);
  // Settle the external work (assistant/TTS): the production completion path runs from here.
  if (fail) assistantFail(new Error("tts playback failed"));
  else assistant();
  expect(await until(() => native.armed), `seq ${seq}: rearm after playback completion`).toBe(true);
  const events = native.log.slice(logBefore);
  expect(count(events, /^clip_received seq=\d+ ok=true/), `seq ${seq}: one receipt`).toBe(1);
  expect(count(events, /^turn_complete seq=\d+ outcome=/), `seq ${seq}: one terminal transition`).toBe(1);
  expect(count(events, /REARMED/), `seq ${seq}: rearmed exactly once`).toBe(1);
  // Cleanup polls: pending clears, no extra turn is created.
  for (let t = 0; t < 2100; t += 350) await advance(350);
  expect(stt.transcribed - sttBefore, `seq ${seq}: cleanup adds no STT`).toBe(1);
  expect(sent.length - sentBefore, `seq ${seq}: cleanup adds no chat`).toBe(1);
  expect(native.pending).toBe(false);
  return events;
}

describe("follow-up window after a wake reply (real useVoice + WakeWordListener)", () => {
  it("keeps the mic open after the reply, dispatches speech without the wake word, and returns to wake standby after silence", async () => {
    expect(native.detect(1)).toBe(true);
    expect(await until(() => sent.length === 1), "command reaches chat").toBe(true);
    assistant(); // reply and TTS complete: the production completion path runs from here
    // The follow-up mic opens right after the reply and holds the conversation lease.
    expect(await until(() => native.turn?.terminal === true && Boolean(stt.mic?.done)), "follow-up mic opens after the reply").toBe(true);
    expect(native.paused, "native stays paused while the follow-up mic is open").toBe(true);
    expect(native.armed, "no wake-word standby while the follow-up window is open").toBe(false);
    // The user keeps talking without saying the wake word.
    stt.text = "کار دیگری بکن";
    stt.mic.done({ heard: true, silenceMs: 1000 }); // the recorder hands over the end descriptor
    expect(await until(() => sent.length === 2), "follow-up speech is dispatched without the wake word").toBe(true);
    expect(sent[1]).toBe("کار دیگری بکن");
    assistant(); // second reply completes; no further speech arrives
    // Silence beyond the follow-up window releases the lease and returns to wake standby.
    expect(await until(() => native.armed), "silence returns to wake standby").toBe(true);
    expect(sent, "silence adds no chat turn").toHaveLength(2);
    expect(stt.transcribed, "one STT attempt per spoken turn, none for silence").toBe(2);
  });
});

describe("wake → chat → TTS → rearm (real useVoice + WakeWordListener)", () => {
  it("E1 regression: assistant/TTS error and the follow-up mic cannot reopen → the lease is released and the mic rearms", async () => {
    vi.mocked(ensureMicrophonePermission).mockResolvedValue({ ok: false, summary: "microphone denied" });
    await runTurn(1, { fail: true });
  });

  it("a wake command refused by a busy chat is reported as not delivered and the lease still releases", async () => {
    refuseNext = true;
    expect(native.detect(1)).toBe(true);
    expect(await until(() => native.turn?.terminal === true), "turn reaches terminal").toBe(true);
    expect(native.log.filter((e) => /^turn_complete seq=1 outcome=error/.test(e)), "refusal is not a success").toHaveLength(1);
    expect(sent, "nothing was accepted into chat").toHaveLength(0);
    expect(await until(() => native.armed), "lease released; the mic rearms").toBe(true);
  });

  it("ten consecutive wake conversations rearm each time (turn 7: assistant/TTS failure and follow-up mic cannot reopen)", async () => {
    const transitions = [];
    for (let seq = 1; seq <= 10; seq++) {
      // Turn 7: the assistant/TTS fails AND the follow-up mic cannot reopen (one denied permission).
      if (seq === 7) vi.mocked(ensureMicrophonePermission).mockResolvedValueOnce({ ok: false, summary: "microphone denied" });
      const events = await runTurn(seq, { fail: seq === 7 });
      transitions.push(`seq=${seq} ${seq === 7 ? "assistant-failure" : "success"}: ${events.join(" | ")}`);
    }
    console.info("TEN-TURN TRANSITIONS\n" + transitions.join("\n"));
    expect(transitions).toHaveLength(10);
  });
});
