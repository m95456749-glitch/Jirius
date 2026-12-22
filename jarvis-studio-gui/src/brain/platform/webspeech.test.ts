import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
const gemini = vi.hoisted(() => ({ consent: false, audioChunks: [new Uint8Array([1, 0, 2, 0])] }));
const edge = vi.hoisted(() => ({ consent: false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("./geminiTtsConsent", () => ({
  hasGeminiTtsConsent: async () => gemini.consent,
  withGeminiTtsAuthorization: async (signal: AbortSignal | undefined, work: (authorizedSignal: AbortSignal) => Promise<unknown>) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      return await work(controller.signal);
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  },
}));
vi.mock("./edgeTtsConsent", () => ({
  hasEdgeTtsConsent: async () => edge.consent,
  withEdgeTtsAuthorization: async (signal: AbortSignal | undefined, work: (authorizedSignal: AbortSignal) => Promise<unknown>) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      return await work(controller.signal);
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  },
}));
vi.mock("../tts/geminiTts", () => ({
  splitTtsText: (text: string) => [text],
  streamGeminiTtsAudio: async function* () {
    for (const chunk of gemini.audioChunks) yield chunk;
  },
}));
vi.mock("../../i18n", () => ({ getLanguage: () => "fa" }));

import { prewarmEdgeSpeech, stopTtsForCapture, webSpeechTTS } from "./webspeech";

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
    gemini.consent = false;
    gemini.audioChunks = [new Uint8Array([1, 0, 2, 0])];
    edge.consent = false;
    vi.useFakeTimers();
  });
  afterEach(async () => {
    await webSpeechTTS.stop();
    await flush();
    vi.useRealTimers();
  });

  it("starts explicitly enabled tool-free live speech before final response and never replays", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "fa", liveDeltas: true, voice: "fa-IR-DilaraNeural" });
    native.invoke.mockClear();
    stream!.push("سلام؟ ");
    await flush();
    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|edge_speech_stream", expect.objectContaining({ action: "start", text: "سلام؟" }));
    const done = stream!.finish("سلام؟ آماده‌ام!");
    await vi.runAllTimersAsync(); await done;
    const sentences = native.invoke.mock.calls.filter(([name, args]) => name === "plugin:phone|edge_speech_stream" && args.action !== "finish");
    expect(sentences.map(([, args]) => args.text)).toEqual(["سلام؟", "آماده‌ام!"]);
  });

  it("filters prosody tokens split across live model deltas before Edge TTS", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "fa", liveDeltas: true });
    native.invoke.mockClear();
    stream!.push("سلام [chuck");
    stream!.push("le] خوبی؟");
    const done = stream!.finish("سلام [chuckle] خوبی؟");
    await vi.runAllTimersAsync();
    await done;
    const spoken = native.invoke.mock.calls
      .filter(([name, args]) => name === "plugin:phone|edge_speech_stream" && args.action !== "finish")
      .map(([, args]) => args.text)
      .join(" ");
    expect(spoken).toBe("سلام خوبی؟");
    expect(spoken).not.toMatch(/\\[(?:chuckle|pause|breath)\\]/);
  });

  it("does not flush a word-count fragment before actual sentence punctuation", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "en", liveDeltas: true });
    native.invoke.mockClear();
    stream!.push("one two three four five six seven eight nine ");
    await flush();
    expect(native.invoke).not.toHaveBeenCalled();
    stream!.push("continues. ");
    await flush();
    expect(native.invoke).toHaveBeenCalledWith(
      "plugin:phone|edge_speech_stream",
      expect.objectContaining({ action: "start", text: "one two three four five six seven eight nine continues." }),
    );
    const done = stream!.finish("one two three four five six seven eight nine continues.");
    await vi.runAllTimersAsync();
    await done;
  });

  it("pre-warms the Edge socket without sending any reply text", async () => {
    native.invoke.mockResolvedValue({ ok: true });
    prewarmEdgeSpeech({ engine: "edge", language: "fa", voice: "fa-IR-DilaraNeural" });
    await flush();
    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|edge_speech_stream", {
      action: "prewarm", text: "", language: "fa", voice: "fa-IR-DilaraNeural",
    });
  });

  it("cancels a live answer revised by final review rather than replaying it", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "en", liveDeltas: true });
    stream!.push("Original. "); await flush();
    await expect(stream!.finish("Revised.")).rejects.toThrow("revised");
    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|edge_speech_stream", expect.objectContaining({ action: "cancel" }));
  });

  it("never sends speculative sentences, including after reset/cancel", async () => {
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "en" });
    expect(stream).not.toBeNull();
    native.invoke.mockClear();
    stream!.push("This claim has not passed review. ");
    await flush();
    expect(native.invoke).not.toHaveBeenCalled();
    stream!.reset();
    stream!.push("A losing route. ");
    await stream!.cancel();
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it("synthesizes only the authoritative final answer", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "en" });
    stream!.push("Unreviewed claim. ");
    const done = stream!.finish("Reviewed answer. Second sentence.");
    await vi.runAllTimersAsync();
    await done;
    const commands = native.invoke.mock.calls.filter(([name]) => name === "plugin:phone|edge_speech_stream");
    expect(commands.map(([, args]) => args.action)).toEqual(["start", "append", "finish"]);
    expect(commands.map(([, args]) => args.text).join(" ")).not.toContain("Unreviewed");
  });

  it("dispatches the first reviewed sentence without advancing any timer", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "fa", voice: "fa-IR-DilaraNeural" });
    const done = stream!.finish("سلام. آماده‌ام.");
    // Drain promises only: no debounce, batching timer or sentence-delay is allowed.
    for (let i = 0; i < 30; i++) await Promise.resolve();
    const commands = native.invoke.mock.calls.filter(([name]) => name === "plugin:phone|edge_speech_stream");
    expect(commands[0][1]).toMatchObject({ action: "start", text: "سلام.", voice: "fa-IR-DilaraNeural" });
    await vi.runAllTimersAsync();
    await done;
  });

  it("removes fenced code before sentence segmentation and preserves Persian half-spaces", async () => {
    native.invoke.mockResolvedValue({ ok: true, speaking: false });
    const stream = await webSpeechTTS.beginStream({ engine: "edge", language: "fa", voice: "fa-IR-FaridNeural" });
    const done = stream!.finish("خب، می‌ شود.\n```js\nSECRET();\n```\nرفته ‌ ام! 👋");
    await vi.runAllTimersAsync();
    await done;
    const commands = native.invoke.mock.calls.filter(([name]) => name === "plugin:phone|edge_speech_stream");
    const text = commands.map(([, args]) => args.text).join(" ");
    expect(text).toContain("می‌شود");
    expect(text).toContain("رفته‌ام");
    expect(text).not.toMatch(/SECRET|```|👋/u);
    expect(commands[0][1].voice).toBe("fa-IR-FaridNeural");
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

  it("routes mixed-script replies through one multilingual neural voice when Edge was selected", async () => {
    edge.consent = true;
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });
    const speech = webSpeechTTS.speak("سلام, ChatGPT works!", { engine: "edge", language: "fa" });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await speech;
    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|speak", {
      text: "سلام, ChatGPT works!", language: "en", engine: "edge", voice: "en-US-EmmaMultilingualNeural",
    });
  });

  it("strips acoustic persona tokens before sending native speech text", async () => {
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });
    const speech = webSpeechTTS.speak("سلام [chuckle] خوبی؟ [pause]");
    await flush();
    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|speak", {
      text: "سلام خوبی؟", language: "fa",
    });
    await vi.advanceTimersByTimeAsync(150);
    await speech;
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

  it("streams consented Gemini PCM through Android and waits for native completion", async () => {
    gemini.consent = true;
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", { engine: "gemini", apiKey: "test-key", language: "fa" });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await speech;

    const calls = native.invoke.mock.calls;
    expect(calls.map(([name]) => name)).toContain("plugin:phone|begin_pcm_speech");
    expect(calls.map(([name]) => name)).toContain("plugin:phone|write_pcm_speech");
    expect(calls.map(([name]) => name)).toContain("plugin:phone|finish_pcm_speech");
    expect(calls.at(-1)?.[0]).toBe("plugin:phone|poll_speaking");
    expect(calls.find(([name]) => name === "plugin:phone|begin_pcm_speech")?.[1]).toEqual({ language: "fa" });
  });

  it("streams large provider deltas in bounded, frame-aligned PCM batches", async () => {
    gemini.consent = true;
    const audio = new Uint8Array(24_002);
    for (let i = 0; i < audio.length; i++) audio[i] = i % 251;
    gemini.audioChunks = [audio.slice(0, 12_001), audio.slice(12_001)];
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", { engine: "gemini", apiKey: "test-key", language: "fa" });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await speech;

    const batches = native.invoke.mock.calls
      .filter(([name]) => name === "plugin:phone|write_pcm_speech")
      .map(([, args]) => Uint8Array.from(atob(args.audioBase64 as string), (char) => char.charCodeAt(0)));
    expect(batches.map((batch) => batch.length)).toEqual([12_000, 12_000, 2]);
    expect(batches.flatMap((batch) => Array.from(batch))).toEqual(Array.from(audio));
  });

  it("routes STOP to the native PCM player while Gemini audio is being read out", async () => {
    gemini.consent = true;
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: true } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", { engine: "gemini", apiKey: "test-key", language: "fa" });
    for (let attempt = 0; attempt < 4; attempt++) {
      await flush();
      if (native.invoke.mock.calls.some(([name]) => name === "plugin:phone|finish_pcm_speech")) break;
    }
    expect(native.invoke.mock.calls.map(([name]) => name)).toContain("plugin:phone|finish_pcm_speech");

    await webSpeechTTS.stop();
    await flush();
    await speech;
    expect(native.invoke.mock.calls.map(([name]) => name)).toContain("plugin:phone|stop_speaking");
  });

  it("keeps selected Gemini voice on-device when its separate consent is absent", async () => {
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", { engine: "gemini", apiKey: "test-key", language: "fa" });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await speech;

    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|speak", { text: "سلام", language: "fa" });
    expect(native.invoke).not.toHaveBeenCalledWith("plugin:phone|begin_pcm_speech", expect.anything());
  });

  it("keeps selected Edge voice on-device when separate consent is absent", async () => {
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", {
      engine: "edge", language: "fa", voice: "fa-IR-FaridNeural",
    });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await speech;

    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|speak", { text: "سلام", language: "fa" });
    expect(native.invoke).not.toHaveBeenCalledWith("plugin:phone|speak", expect.objectContaining({ engine: "edge" }));
  });

  it("starts Edge TTS only with secure consent and forwards the chosen voice", async () => {
    edge.consent = true;
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: false } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", {
      engine: "edge", language: "fa", voice: "fa-IR-FaridNeural",
    });
    await flush();
    await vi.advanceTimersByTimeAsync(150);
    await speech;

    expect(native.invoke).toHaveBeenCalledWith("plugin:phone|speak", {
      text: "سلام", language: "fa", engine: "edge", voice: "fa-IR-FaridNeural",
    });
    expect(native.invoke).not.toHaveBeenCalledWith("plugin:phone|begin_pcm_speech", expect.anything());
  });

  it("surfaces the native Edge failure without falling back to unavailable Android Persian TTS", async () => {
    edge.consent = true;
    let polls = 0;
    native.invoke.mockImplementation(async (name: string) => {
      if (name === "plugin:phone|poll_speaking")
        return ++polls === 1 ? { speaking: false, tts_error: "Edge TTS failed: offline" } : { speaking: false };
      return { ok: true };
    });
    const speech = webSpeechTTS.speak("سلام", { engine: "edge", language: "fa" });
    const failure = expect(speech).rejects.toThrow("Edge TTS connection or playback failed: Edge TTS failed: offline");
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    await failure;
    const speakCalls = native.invoke.mock.calls.filter(([name]) => name === "plugin:phone|speak");
    expect(speakCalls).toHaveLength(1);
    expect(speakCalls[0]?.[1]).toEqual({ text: "سلام", language: "fa", engine: "edge" });
  });

  it("routes STOP to the native Edge worker while synthesis or playback is active", async () => {
    edge.consent = true;
    native.invoke.mockImplementation(async (name: string) =>
      name === "plugin:phone|poll_speaking" ? { speaking: true } : { ok: true });

    const speech = webSpeechTTS.speak("سلام", { engine: "edge", language: "fa" });
    for (let attempt = 0; attempt < 4; attempt++) {
      await flush();
      if (native.invoke.mock.calls.some(([name]) => name === "plugin:phone|speak")) break;
    }
    expect(native.invoke.mock.calls.some(([name]) => name === "plugin:phone|speak")).toBe(true);

    await webSpeechTTS.stop();
    await flush();
    await speech;
    expect(native.invoke.mock.calls.map(([name]) => name)).toContain("plugin:phone|stop_speaking");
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
