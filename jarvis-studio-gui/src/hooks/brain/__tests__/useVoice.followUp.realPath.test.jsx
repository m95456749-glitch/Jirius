/* Test-only, real-path follow-up reproduction.
 * REAL: useVoice.js (startListen / finishListen / idle timer / sendHeard), nativeSpeech.ts
 *       (NativeAudioMicRecorder), voiceCaptureLease.ts, sttProviderSelector (selection logic).
 * MOCKED (boundaries only): the Tauri invoke/event transport (device side is simulated at the
 *       command level: start/poll/stop/cancel capture and start_wake_word lease), the external
 *       STT service (`transcribe`), the external assistant + TTS playback (`sendMessage` duration),
 *       the cloud-consent/settings read, OS microphone permission, the TTS engine bridge,
 *       the barge-in and native-barge event sources, and the wake-word engine handle.
 * Timestamps are virtual (fake timers). The trace contains state and timing only: no audio
 * bytes, no transcript text, no provider payload. */
import { createElement, useEffect, useState } from "react";
import { useChatActivity } from "../../useChatActivity";
import { useChatTurns } from "../useChatTurns";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWordLossCounters, resetWordLossCounters } from "../../../brain/platform/wordLossCounters";

const sim = vi.hoisted(() => {
  const DEVICE_NO_SPEECH_MS = 5_000; // native no-speech window, counted from first frame (Kotlin constant)
  const TRAILING_MS = 1_500; // trailing silence after speech (AudioCapturePolicy, unchanged)
  const DEFAULT_CAPTURE = {
    startDelayMs: 50,
    firstFrameDelayMs: 0,
    speechFromReadyMs: null,
    speechMs: 0,
    startError: "",
  };
  const s = {
    T0: 0,
    events: [],
    plan: [],
    captureIdx: 0,
    sessions: new Map(),
    tts: false,
    sttDelayMs: 600,
    assistantFailNext: 0,
    replyMs: 1500,
    sttTexts: [],
    sttFailNext: 0,
    sent: [],
    ev(name, d) {
      s.events.push({ t: Date.now() - s.T0, name, ...(d || {}) });
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    wavFrom(samplesFloat) {
      const n = samplesFloat.length;
      const buf = new ArrayBuffer(44 + n * 2);
      const v = new DataView(buf);
      const w = (o, str) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      w(0, "RIFF");
      v.setUint32(4, 36 + n * 2, true);
      w(8, "WAVE");
      w(12, "fmt ");
      v.setUint32(16, 16, true);
      v.setUint16(20, 1, true);
      v.setUint16(22, 1, true);
      v.setUint32(24, 16000, true);
      v.setUint32(28, 32000, true);
      v.setUint16(32, 2, true);
      v.setUint16(34, 16, true);
      w(36, "data");
      v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(samplesFloat[i] * 32767), true);
      return new Uint8Array(buf);
    },
    invoke: null,
    DEVICE_NO_SPEECH_MS,
    TRAILING_MS,
    DEFAULT_CAPTURE,
  };
  s.invoke = async (cmd, args) => {
    if (cmd === "plugin:phone|start_wake_word") {
      const site = (new Error().stack || "")
        .split("\n")
        .filter((l) => /useVoice\.js|voiceCaptureLease/.test(l))
        .map((l) =>
          l
            .trim()
            .replace(/^at /, "")
            .replace(/\(.*\/src\//, "("),
        )
        .slice(0, 2)
        .join(" | ");
      s.ev("LEASE", { captureActive: Boolean(args?.captureActive), site });
      return { ok: true };
    }
    if (cmd === "plugin:phone|start_capture") {
      const cfg = { ...DEFAULT_CAPTURE, ...(s.plan[s.captureIdx] || {}) };
      s.lastStopDelay = cfg.stopDelayMs || 0;
      const n = ++s.captureIdx;
      if (s.tts) s.ev("VIOLATION_CAPTURE_DURING_TTS", { n });
      s.ev("NATIVE_START_CALL", { n });
      await s.sleep(cfg.startDelayMs);
      if (cfg.startError) {
        s.ev("NATIVE_START_FAIL", { n });
        return { ok: false, id: args.id, error: cfg.startError };
      }
      const readyAt = Date.now();
      const firstFrameAt = readyAt + cfg.firstFrameDelayMs;
      const effStart = cfg.speechFromReadyMs == null ? null : readyAt + cfg.speechFromReadyMs;
      const effEnd = effStart == null ? null : effStart + cfg.speechMs;
      const speech = effStart != null && effEnd > firstFrameAt;
      if (speech && effStart < firstFrameAt)
        s.ev("SPEECH_ONSET_BEFORE_FIRST_FRAME", { n, lostMs: firstFrameAt - effStart });
      const session = {
        stopDelayMs: cfg.stopDelayMs || 0,
        n,
        id: args.id,
        readyAt,
        firstFrameAt,
        effStart,
        effEnd,
        speech,
        endAt: speech
          ? Math.max(effEnd, firstFrameAt) + TRAILING_MS
          : firstFrameAt + DEVICE_NO_SPEECH_MS,
        cancelled: false,
        active: true,
        doneSeen: false,
      };
      if ([...s.sessions.values()].some((x) => x.active))
        s.ev("VIOLATION_OVERLAPPING_CAPTURE", { n });
      s.sessions.set(args.id, session);
      s.ev("NATIVE_READY", {
        n,
        firstFrameAt: firstFrameAt - readyAt,
        speechOffsetFromReady: cfg.speechFromReadyMs,
        speechMs: cfg.speechMs,
      });
      return { ok: true, id: args.id, done: false, listening: true, speech: false, error: "" };
    }
    if (cmd === "plugin:phone|poll_capture") {
      const x = s.sessions.get(args.id);
      if (!x || x.cancelled)
        return {
          ok: false,
          id: args.id,
          done: false,
          listening: false,
          speech: false,
          error: "Capture session not found.",
        };
      const done = Date.now() >= x.endAt;
      if (done && !x.doneSeen) {
        x.doneSeen = true;
        x.active = false;
        s.ev("NATIVE_END", {
          n: x.n,
          speech: x.speech,
          afterReadyMs: x.endAt - x.readyAt,
          lateMs: Date.now() - x.endAt,
        });
      }
      // VAD onset is visible to poll while the capture is still running (Kotlin speechStarted)
      const onsetSeen = x.speech && Date.now() >= Math.max(x.effStart, x.firstFrameAt);
      return {
        ok: true,
        id: args.id,
        done,
        listening: !done,
        speech: done ? x.speech : false,
        speechStarted: onsetSeen,
        error: "",
      };
    }
    if (cmd === "plugin:phone|stop_capture") {
      const x = s.sessions.get(args.id);
      if (!x || x.cancelled)
        return {
          ok: false,
          id: args.id,
          done: false,
          speech: false,
          audio: "",
          error: "Capture session not found.",
        };
      if (x.stopDelayMs) {
        s.ev("NATIVE_STOP_DELAYED", { n: x.n, ms: x.stopDelayMs });
        await s.sleep(x.stopDelayMs);
      }
      const now = Date.now();
      const until = Math.min(now, x.endAt);
      const count = Math.max(0, Math.round((until - x.firstFrameAt) * 16));
      const heardNow = x.speech && now >= x.effStart;
      const samples = new Float32Array(count);
      if (heardNow) {
        for (let i = 0; i < count; i++) {
          const tAbs = x.firstFrameAt + i / 16;
          if (tAbs >= x.effStart && tAbs < x.effEnd)
            samples[i] = 0.3 * Math.sin((2 * Math.PI * 200 * i) / 16000);
        }
      }
      const audio = heardNow ? Buffer.from(s.wavFrom(samples)).toString("base64") : "";
      x.active = false;
      x.stopped = true;
      s.ev("NATIVE_STOP", {
        n: x.n,
        speech: heardNow,
        audioBytes: audio ? Buffer.from(audio, "base64").length : 0,
      });
      return { ok: true, id: args.id, done: true, speech: heardNow, audio, error: "" };
    }
    if (cmd === "plugin:phone|cancel_capture") {
      const x = s.sessions.get(args.id);
      if (x) {
        x.cancelled = true;
        x.active = false;
        s.ev("NATIVE_CANCEL", { n: x.n });
      }
      return { ok: true, id: args.id, done: true, error: "" };
    }
    return null; // unrelated plugin commands (companion observe, etc.) are not part of this path
  };
  return s;
});

// Pass-through spy on the REAL lease function: records which useVoice.js call site asked for it.
vi.mock("../../../brain/platform/voiceCaptureLease", async (actual) => {
  const real = await actual();
  return {
    ...real,
    setVoiceCaptureLease: (active) => {
      const site = (new Error().stack || "")
        .split("\n")
        .filter((l) => /useVoice\.js/.test(l))
        .map((l) =>
          l
            .trim()
            .replace(/^at /, "")
            .replace(/^.*\/useVoice\.js:/, "useVoice.js:"),
        )
        .slice(0, 1)
        .join("");
      sim.ev("LEASE_REQUEST", { captureActive: Boolean(active), site });
      return real.setVoiceCaptureLease(active);
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd, args) => sim.invoke(cmd, args),
  addPluginListener: async () => () => {},
}));
vi.mock("../../../brain/platform/cloudAudioConsent", () => ({
  requireCloudAudioReady: vi.fn(async () => "groq"),
  getCloudAudioProvider: vi.fn(async () => "groq"),
  hasCloudAudioConsent: vi.fn(async () => true),
  withCloudAudioRequest: async (signal, work) => work(signal || new AbortController().signal),
  CLOUD_AUDIO_SETTINGS_CHANGED: "arvo-cloud-audio-settings-changed",
}));
vi.mock("../../../brain/platform/sttProviderSelector", async (actual) => ({
  ...(await actual()),
  // settings read only: provider groq, experimental on (the real selector logic still runs)
  loadSttSelection: vi.fn(async () => ({ provider: "groq", experimentalEnabled: true })),
}));
vi.mock("../../../brain/platform", () => ({
  ensureMicrophonePermission: vi.fn(async () => ({ ok: true })),
  closeAssist: vi.fn(async () => false),
  pollAssist: vi.fn(async () => ({ pressed: false, compact: false })),
}));
vi.mock("../../../brain/platform/webspeech", () => ({
  webSpeechTTS: {
    stop: vi.fn(),
    speak: vi.fn((...a) => sim.speakImpl(...a)),
    beginStream: vi.fn(async () => null),
  },
  speakNativeLocal: vi.fn(async () => {}),
  stopTtsForCapture: vi.fn(async () => true),
  prewarmEdgeSpeech: vi.fn(),
}));
vi.mock("../../../brain/platform/bargeIn", () => ({
  BargeInCapture: class {
    async start() {
      sim.ev("BARGE_CAPTURE_START_ATTEMPT");
    }
    cancel() {}
  },
}));
vi.mock("../../../brain/platform/nativeBarge", () => ({ watchNativeBarge: () => () => {} }));
vi.mock("../../../brain/platform/wakeword", () => ({
  emitWakeDiagnosticToast: vi.fn(),
  syncWakeWord: vi.fn(),
}));
vi.mock("../storage", () => ({ saveStored: vi.fn() }));
vi.mock("../../../brain/platform/voskOffline", () => ({
  transcribeVoskOffline: vi.fn(async () => ""),
  releaseVoskOffline: vi.fn(),
}));
vi.mock("../../../brain/platform/stt", async (actual) => ({
  ...(await actual()),
  // external STT service boundary: decodes the clip only to decide whether speech is in it
  transcribe: vi.fn(async (blob) => {
    sim.ev("STT_START", { bytes: blob.size });
    await sim.sleep(sim.sttDelayMs);
    if (sim.sttFailNext > 0) { sim.sttFailNext--; sim.ev("STT_FAIL"); throw new Error("injected STT failure"); }
    let rms = 0;
    if (blob.size > 44) {
      const d = new DataView(await blob.arrayBuffer());
      let acc = 0;
      const n = (d.byteLength - 44) / 2;
      for (let i = 0; i < n; i++) {
        const x = d.getInt16(44 + i * 2, true) / 32768;
        acc += x * x;
      }
      rms = n ? Math.sqrt(acc / n) : 0;
    }
    const heard = rms > 0.02;
    sim.ev("STT_END", { heard, bytes: blob.size });
    if (sim.sttTexts.length) return sim.sttTexts.shift(); // Track W: scripted transcript per utterance
    return heard ? "متن کاربر" : "";
  }),
}));

const { useVoice } = await import("../useVoice");

let voice;
let renderer;
let props;
let chatMessages = [];
const stored0 = () => ({ groqKey: "gsk_test", language: "fa" });
function App(input) {
  const { memoryRef, chatBase, ...voiceInput } = input;
  const [messages, setMessages] = useState([]);
  // REAL production chain: useChatTurns.sendMessage -> useChatActivity.begin -> React message state.
  const activity = useChatActivity(memoryRef, setMessages, input.pushWarning);
  const chat = useChatTurns({ ...chatBase, beginChat: activity.begin });
  const value = useVoice({ ...voiceInput, sendMessage: chat.sendMessage });
  useEffect(() => {
    voice = value;
  });
  useEffect(() => {
    chatMessages = messages;
    const users = messages.filter((m) => m.role === "user").length;
    if (users !== sim.uiUserCount) {
      sim.uiUserCount = users;
      sim.ev("UI_USER_MSG", { count: users });
    }
  }, [messages]);
  return null;
}

const flush = async (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
async function until(pred, label, maxMs = 90_000, step = 25) {
  for (let spent = 0; spent <= maxMs; spent += step) {
    if (pred()) return;
    await flush(step);
  }
  throw new Error(
    `timeout waiting for ${label}; events: ${sim.events.map((e) => `${e.t}:${e.name}`).join(" ")}`,
  );
}
const count = (name) => sim.events.filter((e) => e.name === name).length;
const at = (name, nth = 1) => sim.events.filter((e) => e.name === name)[nth - 1]?.t;

beforeEach(async () => {
  vi.useFakeTimers();
  sim.events = [];
  sim.plan = [];
  sim.captureIdx = 0;
  sim.sessions = new Map();
  sim.tts = false;
  sim.sttTexts = [];
  sim.sttFailNext = 0;
  sim.sent = [];
  resetWordLossCounters();
  sim.T0 = Date.now();
  sim.assistantFailNext = 0;
  sim.ttsFailNext = 0;
  sim.history = [];
  sim.uiUserCount = 0;
  sim.assistantMs = 50;
  sim.replyMs = sim.replyMs ?? 1_500;
  // External TTS playback boundary: the audible duration is replyMs; failure is a thrown error.
  sim.speakImpl = async () => {
    sim.tts = true;
    sim.ev("TTS_START");
    if (sim.ttsFailNext > 0) {
      sim.ttsFailNext--;
      sim.tts = false;
      sim.ev("TTS_FAIL");
      throw new Error("tts playback unavailable");
    }
    await sim.sleep(sim.replyMs);
    sim.tts = false;
    sim.ev("TTS_END");
  };
  globalThis.localStorage = {
    getItem: (k) =>
      k === "STT_PROVIDER" ? "groq" : k === "ENABLE_EXPERIMENTAL_STT" ? "true" : null,
    setItem() {},
    removeItem() {},
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
  vi.stubGlobal("navigator", { userAgent: "Android", vibrate: vi.fn() });
  vi.stubGlobal("document", new EventTarget());
  props = {
    stored: stored0(),
    setStored: vi.fn(),
    secretsReady: true,
    setStatus: vi.fn(),
    busyRef: { current: false },
    brainRef: { current: {} },
    listeningRef: { current: false },
    listenStartingRef: { current: false },
    voiceMarksRef: { current: null },
    turnAbortRef: { current: null },
    memoryRef: {
      // Persistence boundary only: the history store. Counts the entries the real begin() writes.
      current: {
        beginChatTurn: vi.fn(async (user, reply) => {
          sim.ev("USER_COMMIT", {
            len: String(user.content || "").length,
            seq: sim.sent.length + 1,
          });
          sim.sent.push(user.content);
          sim.history.push({ user: user.uiId, reply: reply.uiId });
          return true;
        }),
      },
    },
    chatBase: {
      brainRef: {
        current: {
          // External assistant boundary. Its outcome is the reply text; failure is a thrown error.
          ask: vi.fn(async () => {
            sim.ev("ASSISTANT_START");
            if (sim.assistantFailNext > 0) {
              sim.assistantFailNext--;
              sim.ev("ASSISTANT_FAIL");
              throw new Error("assistant unavailable");
            }
            await sim.sleep(sim.assistantMs);
            sim.ev("ASSISTANT_READY");
            return "reply text";
          }),
          executeAction: vi.fn(async () => ({ ok: true, summary: "done" })),
        },
      },
      busyRef: { current: false },
      userInteractedRef: { current: false },
      mutedRef: { current: false },
      voiceMarksRef: { current: null },
      companionNoteRef: { current: null },
      phoneTaskStopRef: { current: false },
      turnAbortRef: { current: null },
      storedRef: { current: { ...stored0(), tts: "android", agentMode: false } },
      pcRef: { current: null },
      pcCommandRef: { current: false },
      sendConfig: vi.fn(),
      setStatus: vi.fn(),
      pushWarning: vi.fn((m) => sim.ev("WARNING", { len: String(m || "").length })),
    },
    pushWarning: vi.fn((m) => sim.ev("WARNING", { len: String(m || "").length })),
    warmUp: vi.fn(),
  };
  await act(async () => {
    renderer = create(createElement(App, props));
  });
});

afterEach(async (ctx) => {
  const outDir = process.env.JS_RESULTS_DIR || "js-results";
  const fs = await import("node:fs");
  fs.mkdirSync(outDir, { recursive: true });
  const name = expect.getState().currentTestName || "unknown";
  fs.appendFileSync(
    `${outDir}/realpath-trace.txt`,
    `== ${name}\n${sim.events.map((e) => `${String(e.t).padStart(6)}ms ${e.name}${e.n ? ` #${e.n}` : ""}${e.speech !== undefined ? ` speech=${e.speech}` : ""}${e.captureActive !== undefined ? ` captureActive=${e.captureActive}` : ""}${e.afterReadyMs !== undefined ? ` afterReady=${e.afterReadyMs}` : ""}${e.heard !== undefined ? ` heard=${e.heard}` : ""}${e.bytes !== undefined ? ` bytes=${e.bytes}` : ""}${e.site ? ` site=${e.site}` : ""}`).join("\n")}\nsent=${sim.sent.length}\n\n`,
  );
  try {
    await act(async () => renderer?.unmount());
  } catch {
    /* already unmounted by the test */
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Turn 1 is a wake handoff with an utterance at READY; the follow-up plan starts at capture #2.
 * Runs until the conversation has really ended (a lease release) so every later capture is observed. */
async function runConversation(followUpPlan) {
  sim.plan = [
    { startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: 0, speechMs: 1000 },
    ...followUpPlan,
  ];
  void voice.startContinuousVoice(true);
  await until(
    () => count("TTS_END") >= 1 && (count("NATIVE_READY") >= 2 || count("NATIVE_START_FAIL") >= 1),
    "turn 1 reply and follow-up READY or start failure",
  );
  await until(
    () => sim.events.some((e) => e.name === "LEASE" && e.captureActive === false),
    "conversation lease release",
    120_000,
  );
  await flush(1_000);
}

const trace = (label) =>
  sim.events
    .map(
      (e) =>
        `${String(e.t).padStart(6)}ms ${e.name}${e.n ? ` #${e.n}` : ""}${e.speech !== undefined ? ` speech=${e.speech}` : ""}${e.afterReadyMs !== undefined ? ` afterReady=${e.afterReadyMs}` : ""}${e.heard !== undefined ? ` heard=${e.heard}` : ""}`,
    )
    .join("\n") + `\n(${label})`;

describe("real useVoice + NativeAudioMicRecorder: follow-up after TTS_END", () => {
  it("silence after READY: one native end, one lease release, no speech cut", async () => {
    await runConversation([{ startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: null }]);
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
    expect(count("VIOLATION_OVERLAPPING_CAPTURE")).toBe(0);
    expect(count("NATIVE_READY")).toBe(2);
    expect(sim.events.filter((e) => e.name === "NATIVE_END" && e.n === 2).length).toBe(1);
    const lr = sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false);
    expect(lr.length, trace("lease-off")).toBe(1);
    expect(sim.sent.length).toBe(1);
    // native five-second window is counted from the follow-up's first frame
    expect(sim.events.find((e) => e.name === "NATIVE_END" && e.n === 2).afterReadyMs).toBe(5_000);
  });

  it("speech at READY + 0 ms (900 ms): clip, STT, one user commit", async () => {
    await runConversation([
      { startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: 0, speechMs: 900 },
    ]);
    expect(count("STT_END")).toBe(2);
    expect(sim.sent.length).toBe(2);
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
    expect(sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length).toBe(
      1,
    );
  });

  it("speech at READY + 100 ms (900 ms): clip, STT, one user commit", async () => {
    await runConversation([
      { startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: 100, speechMs: 900 },
    ]);
    expect(sim.sent.length).toBe(2);
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
  });

  it("speech at READY + 500 ms (900 ms): clip, STT, one user commit", async () => {
    await runConversation([
      { startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: 500, speechMs: 900 },
    ]);
    expect(sim.sent.length).toBe(2);
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
  });

  it("speech that starts inside the 5 s window and is still going at 5 s after READY is not cut", async () => {
    await runConversation(
      [{ startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: 1000, speechMs: 4500 }],
      { settleMs: 12_000 },
    );
    expect(count("NATIVE_END"), trace("long utterance")).toBeGreaterThanOrEqual(2);
    // the follow-up clip (capture #2) must reach STT and commit a user message
    expect(
      sim.events.filter((e) => e.name === "STT_END" && e.heard).length,
      trace("long utterance"),
    ).toBe(2);
    expect(sim.sent.length, trace("long utterance")).toBe(2);
  });

  it("speech that starts at READY + 4800 ms (1000 ms) is not cut at the 5 s JS timer", async () => {
    await runConversation(
      [{ startDelayMs: 50, firstFrameDelayMs: 0, speechFromReadyMs: 4800, speechMs: 1000 }],
      { settleMs: 12_000 },
    );
    expect(
      sim.events.filter((e) => e.name === "STT_END" && e.heard).length,
      trace("onset 4800"),
    ).toBe(2);
    expect(sim.sent.length, trace("onset 4800")).toBe(2);
  });

  it("startup failure of the follow-up releases the lease exactly once and a fresh start works", async () => {
    await runConversation([{ startError: "AudioRecord busy" }]);
    const offs = sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length;
    expect(offs, trace("startup failure")).toBe(1);
    sim.plan.push({ startDelayMs: 50, speechFromReadyMs: null });
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === 3),
      "fresh start READY after failure",
    );
    expect(sim.events.filter((e) => e.name === "NATIVE_START_FAIL").length).toBe(1);
  });
});

describe("lease ownership: one effective release per ownership, fresh start afterwards", () => {
  const leaseOff = () =>
    sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length;

  it("manual stop during a follow-up releases the lease exactly once and does not reopen the mic", async () => {
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: null },
    ];
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === 2),
      "follow-up READY",
    );
    await flush(1_000);
    await act(async () => {
      await voice.stopContinuousVoice();
    });
    await flush(12_000);
    expect(leaseOff(), trace("manual stop")).toBe(1);
    expect(count("NATIVE_START_CALL"), trace("manual stop")).toBe(2);
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
  });

  it("unmount during a follow-up releases the lease exactly once", async () => {
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: null },
    ];
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === 2),
      "follow-up READY",
    );
    await flush(1_000);
    await act(async () => renderer.unmount());
    await flush(1_000);
    expect(leaseOff(), trace("unmount")).toBe(1);
    renderer = null;
  });

  it("after a silent standby a fresh wake start takes a new lease and reaches READY", async () => {
    await runConversation([{ startDelayMs: 50, speechFromReadyMs: null }]);
    expect(leaseOff()).toBe(1);
    const readyBefore = count("NATIVE_READY");
    sim.plan.push({ startDelayMs: 50, speechFromReadyMs: null });
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === readyBefore + 1),
      "fresh wake READY",
    );
    expect(
      sim.events.filter((e) => e.name === "LEASE" && e.captureActive === true).length,
    ).toBeGreaterThanOrEqual(3);
  });
});

/** Ten consecutive real follow-ups (speech at READY+0 ms, 800 ms each) after one wake turn, then silence to standby. */
describe("gate A: one wake turn and ten consecutive real follow-ups", () => {
  it("each turn has one clip, one STT, one committed user message, one follow-up READY; then standby", async () => {
    const FU = 10;
    sim.plan = [{ startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 }];
    for (let i = 0; i < FU; i++)
      sim.plan.push({ startDelayMs: 50, speechFromReadyMs: 0, speechMs: 800 });
    sim.plan.push({ startDelayMs: 50, speechFromReadyMs: null }); // final silence
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === FU + 2),
      "eleventh follow-up READY",
    );
    await until(
      () => sim.events.some((e) => e.name === "LEASE" && e.captureActive === false),
      "standby",
      120_000,
    );
    await flush(1_000);
    expect(count("NATIVE_READY"), trace("gate A")).toBe(FU + 2);
    expect(sim.events.filter((e) => e.name === "STT_END" && e.heard).length, trace("gate A")).toBe(
      FU + 1,
    );
    expect(sim.sent.length, trace("gate A")).toBe(FU + 1);
    expect(sim.events.filter((e) => e.name === "STT_START").length).toBe(FU + 1);
    expect(
      sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length,
      trace("gate A"),
    ).toBe(1);
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
    expect(count("VIOLATION_OVERLAPPING_CAPTURE")).toBe(0);
  });
});

/** Ten separate wake turns: each starts with a fresh wake handoff, one utterance, then silence to standby. */
describe("gate B: ten wake-based turns", () => {
  it("each wake turn yields one clip, one STT, one commit, one lease release and a fresh READY", async () => {
    for (let i = 1; i <= 10; i++) {
      const readyBefore = count("NATIVE_READY");
      const leaseOffBefore = sim.events.filter(
        (e) => e.name === "LEASE" && e.captureActive === false,
      ).length;
      const sentBefore = sim.sent.length;
      sim.plan.push(
        { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
        { startDelayMs: 50, speechFromReadyMs: null },
      );
      void voice.startContinuousVoice(true);
      await until(
        () =>
          sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length >
          leaseOffBefore,
        `wake turn ${i} standby`,
        120_000,
      );
      await flush(1_000);
      expect(count("NATIVE_READY") - readyBefore, `wake turn ${i}: captures`).toBe(2);
      expect(sim.sent.length - sentBefore, `wake turn ${i}: commits`).toBe(1);
      expect(sim.sent.length - sentBefore, `wake turn ${i}`).toBe(1);
      expect(
        sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length -
          leaseOffBefore,
        `wake turn ${i}: lease releases`,
      ).toBe(1);
    }
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
  }, 240_000);
});

/** Speech relative to the end of the spoken reply (TTS_END). READY follows TTS_END by the 50 ms native start in this harness. */
describe("gate C: speech at 0/100/500 ms after TTS_END", () => {
  for (const afterTtsMs of [0, 100, 500]) {
    it(`speech starting ${afterTtsMs} ms after TTS_END reaches one clip and one commit`, async () => {
      await runConversation([
        { startDelayMs: 50, speechFromReadyMs: afterTtsMs - 50, speechMs: 900 },
      ]);
      expect(
        sim.events.filter((e) => e.name === "STT_END" && e.heard).length,
        trace(`after TTS ${afterTtsMs}`),
      ).toBe(2);
      expect(sim.sent.length, trace(`after TTS ${afterTtsMs}`)).toBe(2);
      expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
    });
  }
});

describe("gate D/E/F: failures, delayed native events and recovery", () => {
  it("assistant failure on a follow-up ends the turn once, releases the lease once, and a fresh wake works", async () => {
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
    ];
    void voice.startContinuousVoice(true);
    await until(() => count("TTS_END") >= 1, "turn 1 reply");
    sim.assistantFailNext = 1; // arm the failure for the follow-up's reply only
    await until(
      () => sim.events.some((e) => e.name === "LEASE" && e.captureActive === false),
      "conversation end after assistant failure",
      120_000,
    );
    await flush(1_000);
    expect(count("ASSISTANT_FAIL")).toBe(1);
    expect(
      sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length,
      trace("assistant failure"),
    ).toBe(1);
    const readyBefore = count("NATIVE_READY");
    sim.plan.push({ startDelayMs: 50, speechFromReadyMs: null });
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === readyBefore + 1),
      "fresh wake after assistant failure",
    );
  });

  it("delayed native stop does not duplicate the commit or the lease release", async () => {
    await runConversation([
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900, stopDelayMs: 700 },
    ]);
    expect(count("NATIVE_STOP_DELAYED")).toBe(1);
    expect(sim.sent.length, trace("delayed stop")).toBe(2);
    expect(
      sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length,
      trace("delayed stop"),
    ).toBe(1);
  });
});

describe("gate E2: TTS playback failure is separate from assistant failure", () => {
  it("TTS playback failure on a follow-up releases the lease once and a fresh wake reaches READY", async () => {
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
    ];
    void voice.startContinuousVoice(true);
    await until(() => count("TTS_END") >= 1, "turn 1 reply");
    sim.ttsFailNext = 1; // arm for the follow-up's playback only
    await until(
      () => sim.events.some((e) => e.name === "LEASE" && e.captureActive === false),
      "conversation end after TTS failure",
      120_000,
    );
    await flush(1_000);
    expect(count("TTS_FAIL"), trace("tts failure")).toBe(1);
    expect(count("ASSISTANT_FAIL")).toBe(0);
    expect(count("VIOLATION_CAPTURE_DURING_TTS"), trace("tts failure")).toBe(0);
    expect(
      sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length,
      trace("tts failure"),
    ).toBe(1);
    const readyBefore = count("NATIVE_READY");
    sim.plan.push({ startDelayMs: 50, speechFromReadyMs: null });
    void voice.startContinuousVoice(true);
    await until(
      () => sim.events.some((e) => e.name === "NATIVE_READY" && e.n === readyBefore + 1),
      "fresh wake after TTS failure",
    );
  });
});

/** REAL chat chain: useChatTurns.sendMessage -> useChatActivity.begin -> React message state.
 *  Only the assistant (`brain.ask`), TTS playback and the history persistence boundary are mocked. */
describe("real chat chain: user message and history per turn", () => {
  const standbyCount = () =>
    sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length;
  const uiEvents = () => sim.events.filter((e) => e.name === "UI_USER_MSG");

  it("wake + 10 follow-ups: one user message per heard turn, created only after its STT_END, one history entry each", async () => {
    sim.plan = [{ startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 }];
    for (let i = 0; i < 10; i++)
      sim.plan.push({ startDelayMs: 50, speechFromReadyMs: 0, speechMs: 800 });
    sim.plan.push({ startDelayMs: 50, speechFromReadyMs: null });
    void voice.startContinuousVoice(true);
    await until(() => standbyCount() >= 1, "standby after 10 follow-ups", 120_000);
    await flush(1_000);
    const heard = sim.events.filter((e) => e.name === "STT_END" && e.heard);
    expect(heard.length, trace("chat 11 turns")).toBe(11);
    expect(count("USER_COMMIT"), trace("chat commit")).toBe(11);
    expect(sim.history.length, trace("chat history")).toBe(11);
    expect(uiEvents().length, trace("chat ui user messages")).toBe(11);
    uiEvents().forEach((e, i) => {
      expect(e.count, `ui count at turn ${i + 1}`).toBe(i + 1);
      expect(
        e.t >= heard[i].t,
        `user message ${i + 1} created before its STT_END (ui=${e.t} stt=${heard[i].t})`,
      ).toBe(true);
    });
    expect(count("VIOLATION_CAPTURE_DURING_TTS")).toBe(0);
  }, 240_000);

  it("assistant failure and TTS playback failure add no duplicate or ghost user message", async () => {
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
    ];
    void voice.startContinuousVoice(true);
    await until(() => count("TTS_END") >= 1, "turn 1 reply");
    sim.assistantFailNext = 1;
    await until(() => standbyCount() >= 1, "standby after assistant failure", 120_000);
    await flush(1_000);
    expect(count("ASSISTANT_FAIL")).toBe(1);
    expect(sim.history.length, trace("assistant failure history")).toBe(2);
    expect(uiEvents().at(-1)?.count, trace("assistant failure ui")).toBe(2);

    const before = { heard: count("STT_END"), hist: sim.history.length, ui: uiEvents().length };
    sim.plan.push(
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
    );
    void voice.startContinuousVoice(true);
    await until(() => count("TTS_END") >= 2, "fresh wake turn reply");
    sim.ttsFailNext = 1;
    await until(() => standbyCount() >= 2, "standby after TTS failure", 120_000);
    await flush(1_000);
    expect(count("TTS_FAIL")).toBe(1);
    const heardDelta = count("STT_END") - before.heard;
    expect(sim.history.length - before.hist, trace("tts failure history")).toBe(heardDelta);
    expect(uiEvents().length - before.ui, trace("tts failure ui")).toBe(heardDelta);
  }, 240_000);

  it("10 independent wake turns: each adds exactly one user message and one history entry", async () => {
    for (let i = 1; i <= 10; i++) {
      const hist = sim.history.length;
      const ui = uiEvents().length;
      const stby = standbyCount();
      sim.plan.push(
        { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
        { startDelayMs: 50, speechFromReadyMs: null },
      );
      void voice.startContinuousVoice(true);
      await until(() => standbyCount() > stby, `wake turn ${i} standby`, 120_000);
      await flush(1_000);
      expect(sim.history.length - hist, `wake turn ${i} history`).toBe(1);
      expect(uiEvents().length - ui, `wake turn ${i} ui user message`).toBe(1);
    }
    expect(uiEvents().at(-1)?.count).toBe(sim.uiUserCount);
  }, 360_000);
});

describe("Track W: STT loss, full text and joiner chain through the real voice path", () => {
  const standbyCount = () =>
    sim.events.filter((e) => e.name === "LEASE" && e.captureActive === false).length;
  const uiEvents = () => sim.events.filter((e) => e.name === "UI_USER_MSG");

  it("an STT failure adds no bubble, no history and no commit, and counts word_lost_stt_error once", async () => {
    sim.plan = [{ startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 }];
    sim.sttFailNext = 1;
    void voice.startContinuousVoice(true);
    await until(() => standbyCount() >= 1, "standby after STT failure", 120_000);
    await flush(1_000);
    expect(count("STT_FAIL"), trace("stt failure injected")).toBe(1);
    expect(count("USER_COMMIT"), trace("no commit after STT failure")).toBe(0);
    expect(sim.history.length, trace("no history after STT failure")).toBe(0);
    expect(uiEvents().length, trace("no bubble after STT failure")).toBe(0);
    expect(sim.sent, "no false success").toEqual([]);
    expect(getWordLossCounters().word_lost_stt_error, "one content-free count").toBe(1);
  }, 120_000);

  it("full text keeps ZWNJ, digits and punctuation; only Arabic ي/ك are mapped to Persian", async () => {
    // Input has Arabic kaf and a ZWNJ inside "می‌خواهم". Expected: kaf mapped, everything else intact.
    sim.sttTexts = ["می\u200cخواهم ۳ كتاب بخرم، ۱۲۰۰ تومان؟"];
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 1000 },
      { startDelayMs: 50, speechFromReadyMs: null },
    ];
    void voice.startContinuousVoice(true);
    await until(() => standbyCount() >= 1, "standby after one full-text turn", 120_000);
    await flush(1_000);
    expect(sim.sent, trace("full text")).toEqual(["می\u200cخواهم ۳ کتاب بخرم، ۱۲۰۰ تومان؟"]);
    expect(sim.history.length).toBe(1);
    expect(uiEvents().length).toBe(1);
  }, 120_000);

  it("an English joiner keeps the chain: first part and next part are sent once, no word lost or repeated", async () => {
    // Persian "و" is not in the joiner list (JOINER in stt.ts is English/Hinglish). Extending it is a
    // post-processing change that needs an A/B on real audio, so it is not changed here.
    sim.sttTexts = ["I want to buy and", "tea"];
    sim.plan = [
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
      { startDelayMs: 50, speechFromReadyMs: 0, speechMs: 900 },
      { startDelayMs: 50, speechFromReadyMs: null },
    ];
    void voice.startContinuousVoice(true);
    await until(() => standbyCount() >= 1, "standby after joined chain", 120_000);
    await flush(1_000);
    expect(sim.sent, trace("joined chain")).toEqual(["I want to buy and tea"]);
    expect(sim.history.length).toBe(1);
  }, 120_000);
});
