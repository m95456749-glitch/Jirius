import { afterEach, beforeEach, expect, it, vi } from "vitest";
const engine = vi.hoisted(() => ({ invoke: vi.fn(), allowed: true, provider: "android" }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: engine.invoke }));
vi.mock("./cloudAudioConsent", () => ({
  hasCloudAudioConsent: async () => engine.allowed,
  getCloudAudioProvider: async () => engine.provider,
  withCloudAudioRequest: async (signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<unknown>) => work(signal || new AbortController().signal),
}));
import { NativeMicRecorder, transcribeNativeAudio } from "./nativeSpeech";
beforeEach(() => { vi.useFakeTimers(); engine.allowed = true; engine.provider = "android"; engine.invoke.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

it("displays native partials but returns only the final result without a cloud upload", async () => {
  let polls = 0;
  engine.invoke.mockImplementation(async (_name, args) => args.action === "start"
    ? { ok: true, done: false, partial: "سلا" }
    : { ok: true, done: ++polls > 0, text: "سلام", partial: "سلام" });
  const preview = vi.fn(), ended = vi.fn();
  const mic = new NativeMicRecorder("fa", preview);
  await mic.start(); mic.onSpeechEnd(ended);
  await flush();
  expect(preview).toHaveBeenCalledWith("سلا");
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  const result = await mic.stop() as Blob & { nativeTranscript: string };
  expect(result.nativeTranscript).toBe("سلام");
  expect(ended).toHaveBeenCalledWith({ heard: true, silenceMs: 1000 });
  expect(engine.invoke.mock.calls.every(([name]) => name === "plugin:phone|native_speech")).toBe(true);
});

it("signals readiness once only after native speech reports the microphone listening", async () => {
  let polls = 0;
  engine.invoke.mockImplementation(async (_name, args) => args.action === "start"
    ? { ok: true, done: false, listening: false }
    : ++polls === 1
      ? { ok: true, done: false, listening: true }
      : { ok: true, done: true, listening: true, text: "سلام" });
  const onReady = vi.fn();
  const mic = new NativeMicRecorder();
  await mic.start({ onReady });
  await flush();
  await vi.advanceTimersByTimeAsync(100);
  await flush();
  await vi.advanceTimersByTimeAsync(100);
  await flush();
  expect(onReady).toHaveBeenCalledTimes(1);
  mic.cancel();
});

it("cancels the recognizer and discards late results", async () => {
  engine.invoke.mockResolvedValue({ ok: true, done: false });
  const mic = new NativeMicRecorder();
  await mic.start(); await flush(); mic.cancel(); await flush();
  const result = await mic.stop() as Blob & { nativeError: Error };
  expect(result.nativeError.name).toBe("AbortError");
  expect(engine.invoke.mock.calls.some(([, args]) => args.action === "cancel")).toBe(true);
});

it("fails closed without separate Android consent", async () => {
  engine.allowed = false;
  const mic = new NativeMicRecorder();
  await expect(mic.start()).rejects.toThrow("اجازه"); await flush();
  const result = await mic.stop() as Blob & { nativeError: Error };
  expect(result.nativeError.message).toContain("اجازه");
  expect(engine.invoke).not.toHaveBeenCalled();
});

it("propagates native engine errors rather than converting partial text to a command", async () => {
  engine.invoke.mockResolvedValue({ ok: true, done: true, partial: "حذف", error: "language unavailable" });
  const mic = new NativeMicRecorder();
  await expect(mic.start()).rejects.toThrow("language unavailable"); await flush();
  const result = await mic.stop() as Blob & { nativeError: Error };
  expect(result.nativeError.message).toBe("language unavailable");
});

it("decodes the original audio locally to PCM16 and never starts a fresh microphone for fallback", async () => {
  vi.stubGlobal("AudioContext", class {
    async decodeAudioData() { return { duration: 0.1 }; }
    async close() {}
  });
  vi.stubGlobal("OfflineAudioContext", class {
    destination = {};
    createBufferSource() { return { connect() {}, start() {}, buffer: null }; }
    async startRendering() { return { getChannelData: () => new Float32Array([0, 0.5, -0.5]) }; }
  });
  engine.provider = "groq";
  engine.invoke.mockResolvedValue({ ok: true, done: true, text: "متن ضبط قبلی" });
  expect(await transcribeNativeAudio(new Blob(["original voice"]), "fa")).toBe("متن ضبط قبلی");
  const first = engine.invoke.mock.calls[0][1];
  expect(first.action).toBe("audio"); expect(first.language).toBe("fa");
  expect(first.audio).toBeTruthy();
  expect(engine.invoke.mock.calls.some(([, args]) => args.action === "start")).toBe(false);
});
