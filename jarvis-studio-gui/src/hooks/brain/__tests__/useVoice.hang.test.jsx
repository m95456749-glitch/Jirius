/* Voice requests (2026-12-04, "chained commands hardly work"): a command cut by a pause
 * on a joiner listens on for the rest, a wake heard while busy says why, and a wake's
 * command goes out as a spoken request. The mic, the recogniser and the wake engine are
 * stand-ins; the joiner rule itself is stt.ts's own. */
import { createElement, useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sttSelection = vi.hoisted(() => ({ provider: "groq", experimentalEnabled: true }));
const mic = { done: null, noSpeechMs: undefined, starts: 0 };
let wake = null; // the options useVoice hands the wake singleton
let barge;
let heard = ""; // what the recogniser writes for the next recording

vi.mock("../../../brain/platform/cloudAudioConsent", () => ({
  requireCloudAudioReady: vi.fn(async () => "groq"),
  getCloudAudioProvider: vi.fn(async () => "groq"),
  CLOUD_AUDIO_SETTINGS_CHANGED: "arvo-cloud-audio-settings-changed",
}));
vi.mock("../../../brain/platform/sttProviderSelector", () => ({
  loadSttSelection: vi.fn(async () => ({ ...sttSelection })),
  selectSttProvider: (selection, options = {}) => options.nativeWake ? "android" :
    selection.experimentalEnabled ? selection.provider : "android",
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
  BargeInCapture: class {
    triggered = false;
    async start(options) { barge = { options, capture: this }; }
    cancel() { this.cancelled = true; }
  },
}));
vi.mock("../../../brain/platform/wakeword", () => ({
  emitWakeDiagnosticToast: vi.fn(),
  syncWakeWord: (opts) => {
    wake = opts;
  },
}));
vi.mock("../../../brain/platform/voiceCaptureLease", () => ({
  setVoiceCaptureLease: vi.fn(async () => {}),
}));
vi.mock("../storage", () => ({ saveStored: vi.fn() }));
vi.mock("../../../brain/platform/voskOffline", () => ({
  transcribeVoskOffline: vi.fn(async () => "سلام"),
  releaseVoskOffline: vi.fn(),
}));
vi.mock("../../../brain/platform/stt", async (actual) => ({
  ...(await actual()),
  transcribe: vi.fn(async () => heard),
  MicRecorder: class {
    async start(options) {
      this.heardSpeech = false;
      mic.recorder = this;
      mic.onInterrupted = options?.onInterrupted;
      mic.preview = options?.onPreview;
      mic.starts += 1;
    }
    onSpeechEnd(done, noSpeechMs) {
      mic.done = done;
      mic.noSpeechMs = noSpeechMs;
    }
    async stop() {
      mic.stops = (mic.stops || 0) + 1;
      return new Blob(["audio"]);
    }
    cancel() { mic.cancelled = true; }
    async release() { mic.released = true; }
  },
}));

vi.mock("../../../brain/platform/nativeSpeech", () => ({
  authorizeNativeSpeech: vi.fn(async () => {}),
  NativeAudioMicRecorder: class {
    async start(options) { mic.starts++; mic.nativeAudio = true; mic.recorder = this; mic.onInterrupted = options?.onInterrupted; options?.onReady?.(); }
    onSpeechEnd(done, noSpeechMs) { mic.done = done; mic.noSpeechMs = noSpeechMs; }
    async stop() { mic.stops = (mic.stops || 0) + 1; return Object.assign(new Blob(["audio/wav"]), { audioRecordCapture: true }); }
    async cancel() { mic.cancelled = true; }
    async release() { mic.released = true; }
  },

  transcribeNativeAudio: vi.fn(async () => heard),
  NativeMicRecorder: class {
    constructor(_language, partial) { mic.nativePartial = partial; }
    async start() { mic.starts++; mic.native = true; }
    onSpeechEnd(done) { mic.done = done; }
    async stop() { return Object.assign(new Blob(["native"]), { nativeTranscript: heard }); }
    cancel() { mic.cancelled = true; }
    async release() { mic.released = true; }
  },
}));

const { ensureMicrophonePermission } = await import("../../../brain/platform");
const { requireCloudAudioReady } = await import("../../../brain/platform/cloudAudioConsent");
const { transcribe } = await import("../../../brain/platform/stt");
const { transcribeNativeAudio } = await import("../../../brain/platform/nativeSpeech");
const { setVoiceCaptureLease } = await import("../../../brain/platform/voiceCaptureLease");
const { transcribeVoskOffline, releaseVoskOffline } = await import("../../../brain/platform/voskOffline");
const { webSpeechTTS, speakNativeLocal, stopTtsForCapture, prewarmEdgeSpeech } = await import("../../../brain/platform/webspeech");
const { useVoice } = await import("../useVoice");

let voice;
let props;
let renderer;
let sent; // each request: its text, and the marks that make it `spoken`
function App(input) {
  const value = useVoice(input);
  useEffect(() => {
    voice = value;
  });
  return null;
}

beforeEach(async () => {
  Object.assign(sttSelection, { provider: "groq", experimentalEnabled: true });
  vi.mocked(setVoiceCaptureLease).mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
  vi.stubGlobal("navigator", { userAgent: "Android", vibrate: vi.fn() });
  vi.stubGlobal("document", new EventTarget()); // never "visible": no assistant polling
  Object.assign(mic, { done: null, noSpeechMs: undefined, starts: 0, stops: 0, native: false, cancelled: false, recorder: null, onInterrupted: null });
  heard = "";
  barge = null;
  sent = [];
  const voiceMarksRef = { current: null };
  props = {
    stored: { groqKey: "gsk_test" },
    setStored: vi.fn(),
    secretsReady: true,
    setStatus: vi.fn(),
    busyRef: { current: false },
    brainRef: { current: {} },
    listeningRef: { current: false },
    listenStartingRef: { current: false },
    voiceMarksRef,
    turnAbortRef: { current: null },
    // useChatTurns reads (and clears) the marks as the request goes out.
    sendMessage: vi.fn(async (text) => {
      sent.push({ text, marks: voiceMarksRef.current });
    }),
    pushWarning: vi.fn(),
    warmUp: vi.fn(),
  };
  await act(async () => {
    renderer = create(createElement(App, props));
  });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(transcribe).mockClear();
  vi.mocked(prewarmEdgeSpeech).mockClear();
  vi.mocked(transcribeNativeAudio).mockClear();
  vi.mocked(transcribeVoskOffline).mockClear();
  vi.mocked(releaseVoskOffline).mockClear();
  vi.mocked(ensureMicrophonePermission).mockClear();
});

/** "Hey Jarvis, <text>" as the wake listener hands it over. */
async function wakeSays(text) {
  await act(async () => wake.onCommand(text, { heardAt: 1, transcribedAt: 2 }));
}
/** The open mic hears the speaker stop (or, `heard: false`, nothing said). */
async function speakerStops(end = { heard: true, silenceMs: 1400 }) {
  await act(async () => mic.done(end));
}

describe("STT settlement and hook state recovery", () => {
  it("aborts a hung provider, frees capture, and ignores a late transcript", async () => {
    vi.useFakeTimers();
    let resolveLate;
    let requestSignal;
    vi.mocked(transcribe).mockImplementationOnce((_blob, options) => {
      requestSignal = options.signal;
      return new Promise((resolve) => { resolveLate = resolve; });
    });
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(requestSignal.aborted).toBe(true);
    expect(props.setStatus).toHaveBeenLastCalledWith("idle");
    expect(props.listeningRef.current).toBe(false);
    expect(vi.mocked(setVoiceCaptureLease)).toHaveBeenCalledWith(false);
    expect(props.pushWarning).toHaveBeenCalledWith("خطای ارتباط؛ دوباره تلاش کن");
    await act(async () => { resolveLate("stale transcript"); await Promise.resolve(); });
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.setStatus).toHaveBeenLastCalledWith("idle");
  });

  it("resets hook state and shows a user-facing error when STT rejects", async () => {
    vi.mocked(transcribe).mockRejectedValueOnce(new Error("network unavailable"));
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(props.setStatus).toHaveBeenLastCalledWith("idle");
    expect(props.listeningRef.current).toBe(false);
    expect(props.pushWarning).toHaveBeenCalledWith("network unavailable");
    expect(props.sendMessage).not.toHaveBeenCalled();
  });
});
