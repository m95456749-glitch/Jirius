import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../../i18n", () => ({ getLanguage: () => "fa" }));

import { stopTtsForCapture, webSpeechTTS } from "./webspeech";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

describe("native speech command ordering", () => {
  beforeEach(() => {
    native.invoke.mockReset();
    native.invoke.mockResolvedValue(undefined);
    vi.useFakeTimers();
  });
  afterEach(async () => {
    await webSpeechTTS.stop();
    await flush();
    vi.useRealTimers();
  });

  it("waits for native STOP acknowledgement before capture and fails closed", async () => {
    const stopped = deferred();
    native.invoke.mockImplementationOnce(() => stopped.promise);
    let settled = false;
    const pending = stopTtsForCapture().then((ok) => { settled = true; return ok; });
    await flush();
    expect(settled).toBe(false);
    stopped.resolve();
    expect(await pending).toBe(true);
    native.invoke.mockRejectedValueOnce(new Error("bridge down"));
    expect(await stopTtsForCapture()).toBe(false);
  });

  it("does not let an old completion stop the replacement", async () => {
    const oldCall = deferred();
    native.invoke.mockImplementationOnce(() => oldCall.promise);
    const old = webSpeechTTS.speak("old");
    await flush();
    const replacement = webSpeechTTS.speak("new");
    await flush();
    expect(native.invoke.mock.calls.map(([name]) => name)).toEqual(["plugin:phone|speak"]);
    oldCall.resolve();
    await flush();
    expect(native.invoke.mock.calls.map(([name]) => name)).toEqual(["plugin:phone|speak", "plugin:phone|speak"]);
    await old;
    await webSpeechTTS.stop();
    await replacement;
  });

  it("finishes when speech completes before the first poll", async () => {
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : undefined);
    let finished = false;
    const result = webSpeechTTS.speak("quick").then(() => { finished = true; });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await result;
    expect(finished).toBe(true);
  });

  it("reports a native playback error even after an accepted request", async () => {
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking"
        ? { speaking: false, tts_error: "No Persian text-to-speech voice is available on this device." }
        : { ok: true });
    const result = webSpeechTTS.speak("سلام");
    const error = expect(result).rejects.toThrow("No Persian text-to-speech voice");
    await flush();
    expect(native.invoke.mock.calls[0]).toEqual(["plugin:phone|speak", { text: "سلام", language: "fa" }]);
    await vi.advanceTimersByTimeAsync(150);
    await error;
  });

  it("stops and reports a timeout, allowing cold initialization for a short utterance", async () => {
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: true } : { ok: true });
    const result = webSpeechTTS.speak("سلام");
    const error = expect(result).rejects.toThrow("playback timed out");
    await flush();
    await vi.advanceTimersByTimeAsync(29999);
    expect(native.invoke.mock.calls.some(([name]) => name === "plugin:phone|stop_speaking")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await error;
    await flush();
    expect(native.invoke.mock.calls.some(([name]) => name === "plugin:phone|stop_speaking")).toBe(true);
  });

  it("reports a rejected native command", async () => {
    native.invoke.mockResolvedValueOnce({ ok: false, summary: "engine unavailable" });
    await expect(webSpeechTTS.speak("سلام")).rejects.toThrow("engine unavailable");
  });

  it("does not confuse a failed polling request with completed speech", async () => {
    native.invoke.mockImplementation(async (name: string) => {
      if (name === "plugin:phone|poll_speaking") throw new Error("bridge unavailable");
    });
    let finished = false;
    const result = webSpeechTTS.speak("pending").then(() => { finished = true; });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    expect(finished).toBe(false);
    await webSpeechTTS.stop();
    await result;
  });

  it("orders STOP before a reply that arrives while the previous call is pending", async () => {
    const oldCall = deferred();
    native.invoke.mockImplementationOnce(() => oldCall.promise);
    const old = webSpeechTTS.speak("old");
    await flush();
    await webSpeechTTS.stop();
    const replacement = webSpeechTTS.speak("new");
    oldCall.resolve();
    await flush();
    expect(native.invoke.mock.calls.map(([name]) => name)).toEqual([
      "plugin:phone|speak", "plugin:phone|stop_speaking", "plugin:phone|speak",
    ]);
    await old;
    await webSpeechTTS.stop();
    await replacement;
  });
});
