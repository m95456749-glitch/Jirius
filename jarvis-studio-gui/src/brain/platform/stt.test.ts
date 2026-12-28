import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { endsOnJoiner, isFastExitCommand, isNoiseTranscript, joinChain, normalizePersianTranscript, speechEnd, transcribe, transcribeWithGroq, transcribeWithVertex } from "./stt";

// In-memory stand-in for the encrypted Android bridge; no real providers are contacted.
const secure = vi.hoisted(() => new Map<string, string>());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { name: string; value?: string }) => {
    if (command.endsWith("config_secret_get")) return { ok: true, present: secure.has(args.name), value: secure.get(args.name) };
    if (command.endsWith("config_secret_set")) secure.set(args.name, args.value!);
    if (command.endsWith("config_secret_delete")) secure.delete(args.name);
    return { ok: true };
  }),
}));
vi.mock("../tools/httpClient", async (original) => ({ ...(await original<typeof import("../tools/httpClient")>()), inTauri: () => true }));
const { setCloudAudioProvider, setCloudAudioConsent, hasCloudAudioConsent } = await import("./cloudAudioConsent");
beforeEach(() => {
  const localValues = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => localValues.get(key) ?? null,
    setItem: (key: string, value: string) => { localValues.set(key, value); },
  });
  secure.clear();
  secure.set("cloudAudioProvider", "groq");
  secure.set("cloudAudioConsentGroq", "audio-transcription-v1");
});

// Never load real credentials or call a cloud endpoint in these contract tests.
vi.mock("../providers/vertexAuth", () => ({
  getAccessToken: vi.fn(async () => "test-token"),
  extractProjectId: vi.fn(() => "test-project"),
}));

describe("speechEnd", () => {
  const room = (n: number) => Array<number>(n).fill(0.004);
  const talk = (n: number) => Array.from({ length: n }, (_, i) => (i % 4 === 3 ? 0.03 : 0.08));
  /** The tick it first says "done" on, fed one tick at a time as the recorder does. */
  const endsAt = (levels: number[], noSpeechTicks?: number) =>
    levels.findIndex((_, i) => speechEnd(levels.slice(0, i + 1), noSpeechTicks) !== null);
  /** How it ended, once it has. */
  const endOf = (levels: number[], noSpeechTicks?: number) =>
    speechEnd(levels.slice(0, endsAt(levels, noSpeechTicks) + 1), noSpeechTicks);

  it("waits 4500 ms of silence before ending, never at 4400 ms", () => {
    const prefix = [...room(5), ...talk(20)];
    expect(speechEnd([...prefix, ...room(44)])).toBeNull();
    expect(speechEnd([...prefix, ...room(45)])).toEqual({ heard: true, silenceMs: 4500 });
    expect(endsAt([...prefix, ...room(60)])).toBe(prefix.length - 1 + 45);
  });
  it("waits for both the 4500 ms silence debounce and 6000 ms minimum input", () => {
    expect(endsAt([...talk(20), ...room(30)])).toBe(-1);
    expect(endsAt([...talk(20), ...room(45)])).toBe(20 + 45 - 1);
  });
  it("preserves a 600 ms breath and waits for a 4500 ms tail after resuming", () => {
    const parts = [...room(5), ...talk(10), ...room(6), ...talk(10)];
    expect(endsAt([...parts, ...room(60)])).toBe(parts.length - 1 + 45);
    expect(endOf([...parts, ...room(60)])).toEqual({ heard: true, silenceMs: 4500 });
  });
  it("does not finalize during a mid-command pause shorter than the debounce", () => {
    const prefix = [...room(5), ...talk(10)];
    expect(endsAt([...prefix, ...room(44), ...talk(10)])).toBe(-1);
    expect(endsAt([...prefix, ...room(44), ...talk(10), ...room(45)])).toBeGreaterThanOrEqual(prefix.length + 44 + 10 + 44);
  });
  it("gives up after 8 s of nothing, ignoring a single blip", () => {
    const levels = [...room(30), 0.2, ...room(70)];
    expect(endsAt(levels)).toBe(79);
    expect(endOf(levels)).toEqual({ heard: false, silenceMs: 8000 });
  });
  it("gives up sooner when asked to (the rest of a chain: 4 s)", () => {
    expect(endsAt(room(60), 40)).toBe(39);
    expect(endOf(room(60), 40)).toEqual({ heard: false, silenceMs: 4000 });
  });
  it("doesn't take the noise suppressor settling for speech", () => {
    // Chromium, nothing said, noisy room (2026-11-28).
    const settling = [0, 0, 0.0145, 0.0153, 0.0113, 0.0103, 0.0086, 0.0076, 0.0068, 0.006, 0.0057,
      0.0054, 0.005, 0.0047, 0.0044, 0.0041, 0.0034, 0.0038, 0.0039, 0.0039];
    expect(endsAt([...settling, ...Array<number>(80).fill(0.0037)])).toBeGreaterThanOrEqual(59);
  });
  it("never ends on an analyser that reads only zeros", () => {
    expect(endsAt(Array<number>(200).fill(0))).toBe(-1);
  });
});

describe("isFastExitCommand", () => {
  it.each(["خاموش شو", "بسته شو", "برو بخواب", "بخواب", "دیگه باهات کاری ندارم", "کاری ندارم", "میکروفن رو خاموش کن", "میکروفون رو خاموش کن", "فعلا بای", "فعلاً بای", "بای بای", "خداحافظ", "خدافظ", "فعلاً کافیه", "فعلا کافیه", "تمومه", "ساکت شو", "خروج"])("matches %s", (phrase) => {
    expect(isFastExitCommand(phrase)).toBe(true);
  });
  it("matches punctuation but not incidental mentions", () => {
    expect(isFastExitCommand("خداحافظ! ")).toBe(true);
    expect(isFastExitCommand("لطفاً بگو خاموش شو یعنی چی")).toBe(false);
  });
});

describe("isNoiseTranscript", () => {
  it("screens an echo of the Whisper prompt", () => {
    expect(isNoiseTranscript("A voice command for a phone assistant.")).toBe(true);
    expect(isNoiseTranscript("open YouTube")).toBe(false);
  });
  it("screens Persian filler and the Persian prompt echo", () => {
    expect(isNoiseTranscript("متشکرم")).toBe(true);
    expect(isNoiseTranscript("مرسی.")).toBe(true);
    expect(isNoiseTranscript("یک دستور به فارسی برای دستیار صوتی")).toBe(true);
    expect(isNoiseTranscript("سلام نکس، گفتگوی فارسی با املای دقیق.")).toBe(true);
    expect(isNoiseTranscript("چراغ را روشن کن")).toBe(false);
  });
});

describe("a chain cut by a pause", () => {
  it("is a transcript that stops on a joiner, however Whisper ends the line", () => {
    for (const t of [
      "Turn on the torch and",
      "Turn on the torch and...",
      "Turn on the torch and then.",
      "Set an alarm for 7, then",
      "Turn on the torch, also",
      "Turn on the torch plus",
      "torch on karo aur",
      "torch on karo phir…",
      "Turn on the torch,",
      "Turn on the torch, -",
    ]) {
      expect(endsOnJoiner(t), t).toBe(true);
    }
  });

  it("is not a whole request, or a name or 'more' that ends on a joiner word", () => {
    for (const t of [
      "Turn on the torch.",
      "Turn on the torch and set an alarm for 7.",
      "Open the band app",
      "Open Disney Plus.",
      "Play something on Apple TV plus",
      "volume thoda aur",
      "",
    ]) {
      expect(endsOnJoiner(t), t).toBe(false);
    }
  });

  it("joins the first part and the rest as one request", () => {
    expect(joinChain("Turn on the torch and...", "set an alarm for 7.")).toBe(
      "Turn on the torch and set an alarm for 7.",
    );
    expect(joinChain("Turn on the torch,", "set an alarm for 7")).toBe(
      "Turn on the torch, set an alarm for 7",
    );
  });

  it("with nothing more said, is the first part without its dangling joiner", () => {
    expect(joinChain("Turn on the torch and...", "")).toBe("Turn on the torch");
    expect(joinChain("Turn on the torch, and then.", " ")).toBe("Turn on the torch");
    expect(joinChain("torch on karo aur", "")).toBe("torch on karo");
    expect(joinChain("and...", "")).toBe("");
  });
});

afterEach(() => vi.unstubAllGlobals());

it("transcribes with the first of several pasted Groq keys", async () => {
  const auth: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      auth.push((init?.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ text: "open youtube" }));
    }),
  );
  expect(await transcribe(new Blob(["x"]), { groqKey: "gsk_first\ngsk_second" })).toBe(
    "open youtube",
  );
  expect(auth).toEqual(["Bearer gsk_first"]);
});

it("builds the Speech v2 implicit-recognizer request for Persian", async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify({ results: [{ alternatives: [{ transcript: "سلام" }] }] })),
  );
  vi.stubGlobal("fetch", fetchMock);
  secure.set("cloudAudioProvider", "google");
  secure.set("cloudAudioConsentGoogle", "audio-transcription-v1");
  const controller = new AbortController();
  expect(await transcribeWithVertex(new Blob(["abc"]), "test-credential", "us-central1", "fa", controller.signal)).toBe("سلام");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("https://us-central1-speech.googleapis.com/v2/projects/test-project/locations/us-central1/recognizers/_:recognize");
  expect(init?.method).toBe("POST");
  expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  expect(init?.signal).toBeDefined();
  expect(JSON.parse(init?.body as string)).toEqual({
    config: { autoDecodingConfig: {}, model: "chirp_2", languageCodes: ["fa-IR"], features: { enableAutomaticPunctuation: true } },
    content: "YWJj",
  });
});

it("never falls back from Groq failure to Google even when both are authorized", async () => {
  secure.set("cloudAudioConsentGoogle", "audio-transcription-v1");
  const fetchMock = vi.fn(async (_url: string) => new Response("unavailable", { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(transcribe(new Blob(["abc"]), { groqKey: "test-key", vertexSaJson: "test-credential", language: "fa" })).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalled();
  expect(fetchMock.mock.calls.every(([url]) => url.includes("api.groq.com"))).toBe(true);
});

it("requires selection and independent consent, including direct provider exports", async () => {
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  secure.clear();
  await expect(transcribe(new Blob(["x"]), { groqKey: "key" })).rejects.toThrow();
  secure.set("cloudAudioProvider", "groq");
  await expect(transcribeWithGroq(new Blob(["x"]), "key", "")).rejects.toThrow();
  secure.set("cloudAudioConsentGroq", "audio-transcription-v1");
  secure.set("cloudAudioProvider", "google");
  await expect(transcribeWithVertex(new Blob(["x"]), "credential")).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await hasCloudAudioConsent("groq")).toBe(true);
  expect(await hasCloudAudioConsent("google")).toBe(false);
});

it("fails closed when secure storage cannot be read", async () => {
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("keystore unavailable"));
  await expect(transcribe(new Blob(["x"]), { groqKey: "key" })).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("blocks uploads after a failed consent revocation until the same write succeeds", async () => {
  const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ text: "سلام" })));
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("write failed"));
  await expect(setCloudAudioConsent("groq", false)).rejects.toThrow("write failed");
  expect(await hasCloudAudioConsent("groq")).toBe(true); // old on-disk value, not authorization
  await expect(transcribe(new Blob(["x"]), { groqKey: "key" })).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
  await setCloudAudioConsent("groq", false);
  await expect(transcribe(new Blob(["x"]), { groqKey: "key" })).rejects.toThrow();
  await setCloudAudioConsent("groq", true); // explicit new consent
  expect(await transcribe(new Blob(["x"]), { groqKey: "key" })).toBe("سلام");
});

it("drops an old clip if consent is revoked and regranted while selection is loading", async () => {
  let resolveRead!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  const pending = transcribe(new Blob(["old audio"]), { groqKey: "key" });
  const rejected = expect(pending).rejects.toThrow();
  await setCloudAudioConsent("groq", false);
  await setCloudAudioConsent("groq", true);
  resolveRead({ ok: true, present: true, value: "groq" });
  await rejected;
  expect(fetchMock).not.toHaveBeenCalled();
});

it("drops a late provider response even when the transport ignores abort", async () => {
  let complete!: (response: Response) => void;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { complete = resolve; started(); })));
  const pending = transcribe(new Blob(["old audio"]), { groqKey: "key" });
  const rejected = expect(pending).rejects.toThrow();
  await ready;
  await setCloudAudioConsent("groq", false);
  complete(new Response(JSON.stringify({ text: "late" })));
  await rejected;
});

it("selects Google explicitly even when a Groq key exists", async () => {
  await setCloudAudioProvider("google");
  await setCloudAudioConsent("google", true);
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ results: [{ alternatives: [{ transcript: "سلام" }] }] })));
  vi.stubGlobal("fetch", fetchMock);
  expect(await transcribe(new Blob(["x"]), { groqKey: "key", vertexSaJson: "credential", language: "fa" })).toBe("سلام");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toContain("speech.googleapis.com");
});

it("keeps independent settings and aborts an in-flight upload on revocation", async () => {
  let uploadSignal: AbortSignal | undefined;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    uploadSignal = init.signal as AbortSignal;
    uploadSignal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
    started();
  })));
  await setCloudAudioConsent("google", true);
  expect(await hasCloudAudioConsent("groq")).toBe(true);
  expect(await hasCloudAudioConsent("google")).toBe(true);
  const upload = transcribe(new Blob(["x"]), { groqKey: "key" });
  const failed = expect(upload).rejects.toThrow();
  await ready;
  await setCloudAudioConsent("groq", false);
  await failed;
  expect(uploadSignal?.aborted).toBe(true);
  expect(await hasCloudAudioConsent("groq")).toBe(false);
  expect(await hasCloudAudioConsent("google")).toBe(true);
  await setCloudAudioProvider(null);
});

it("does not start MediaRecorder after cancellation while getUserMedia is pending", async () => {
  let complete!: (stream: unknown) => void;
  let allowed = true;
  const stopped = vi.fn();
  const recorder = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(resolve => { complete = resolve; }) } });
  vi.stubGlobal("MediaRecorder", recorder);
  const { MicRecorder } = await import("./stt");
  const pending = new MicRecorder().start({ shouldContinue: () => allowed });
  allowed = false;
  complete({ getTracks: () => [{ stop: stopped }] });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(recorder).not.toHaveBeenCalled();
});

it("releases microphone tracks if MediaRecorder fails to initialize", async () => {
  const stopped = vi.fn();
  const stream = { getTracks: () => [{ stop: stopped }] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported() { return false; }
    constructor() { throw new Error("recorder unavailable"); }
  });
  const { MicRecorder } = await import("./stt");
  await expect(new MicRecorder().start()).rejects.toThrow("recorder unavailable");
  expect(stopped).toHaveBeenCalledOnce();
});


it("normalizes Arabic yeh/kaf without damaging digits, ZWNJ, punctuation or English", () => {
  expect(normalizePersianTranscript("  مي‌خواهم كد API ۱۲ را بگوييد!  "))
    .toBe("می‌خواهم کد API ۱۲ را بگویید!");
});

it("requests ideal echo/noise processing for conversation without requiring support", async () => {
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported() { return false; }
    state = "recording";
    start() {}
    stop() {}
  });
  const { MicRecorder } = await import("./stt");
  const recorder = new MicRecorder();
  await recorder.start({ voiceProcessing: true });
  expect(getUserMedia).toHaveBeenCalledWith({ audio: {
    echoCancellation: { ideal: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: true },
  } });
  recorder.cancel();
});

it("aborts Groq STT without retrying or falling back to Vertex", async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    started();
  }));
  vi.stubGlobal("fetch", fetchMock);
  const controller = new AbortController();
  const pending = transcribe(new Blob(["fake-audio"]), { groqKey: "test", vertexSaJson: "unused", signal: controller.signal });
  await ready;
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

describe("bounded Groq audio upload", () => {
  afterEach(() => vi.useRealTimers());
  it("fails on 403 immediately without reading HTML or retrying", async () => {
    const cancel = vi.fn(async () => {});
    const json = vi.fn();
    const text = vi.fn(() => new Promise(() => {}));
    const request = vi.fn(async () => ({ ok: false, status: 403, body: { cancel }, json, text }));
    vi.stubGlobal("fetch", request);
    await expect(transcribeWithGroq(new Blob(["voice"]), "key", "", "fa")).rejects.toThrow("ارور ۴۰۳: لطفاً اتصال فیلترشکن به سرور Groq را بررسی کنید");
    expect(request).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
  });
  it("aborts and settles by fifteen seconds even if fetch ignores AbortSignal", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let form: FormData | undefined;
    const request = vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal as AbortSignal; form = init.body as FormData;
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", request);
    const pending = transcribeWithGroq(new Blob(["voice"]), "key", "", "fa");
    const outcome = expect(pending).rejects.toThrow("۱۵ ثانیه");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(request).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(signal?.aborted).toBe(true);
    expect(form?.get("file")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("includes slow response-body decoding in the same deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: () => new Promise(() => {}) })));
    const outcome = expect(transcribeWithGroq(new Blob(["voice"]), "key", "", "fa")).rejects.toThrow("۱۵ ثانیه");
    await vi.advanceTimersByTimeAsync(15_000);
    await outcome;
  });
  it("reports a network rejection once and drops the upload file reference", async () => {
    let form: FormData | undefined;
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      form = init.body as FormData;
      throw new TypeError("Network unavailable");
    });
    vi.stubGlobal("fetch", request);
    await expect(transcribeWithGroq(new Blob(["voice"]), "key", "", "fa")).rejects.toThrow("اتصال فیلترشکن به سرور Groq");
    expect(request).toHaveBeenCalledTimes(1);
    expect(form?.get("file")).toBeNull();
  });
  it("settles external cancellation without waiting for the hard timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const controller = new AbortController();
    const pending = transcribeWithGroq(new Blob(["voice"]), "key", "", "fa", controller.signal);
    const outcome = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await outcome;
    expect(vi.getTimerCount()).toBe(0);
  });
});


it("reports Persian connection guidance when the response body is cut off", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => { throw new TypeError("connection terminated"); } })));
  await expect(transcribeWithGroq(new Blob(["voice"]), "key", "", "fa")).rejects.toThrow("اتصال فیلترشکن به سرور Groq");
});

it("uses a real multipart boundary rather than a bare Content-Type", async () => {
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const encoded = new Request(url, init);
    expect(encoded.headers.get("Content-Type")).toMatch(/^multipart\/form-data; boundary=.+/);
    expect(encoded.headers.get("Accept")).toBe("application/json");
    return new Response(JSON.stringify({ text: "سلام" }));
  });
  vi.stubGlobal("fetch", request);
  expect(await transcribeWithGroq(new Blob(["voice"]), "key", "", "fa")).toBe("سلام");
});

describe("WebView recorder endpoint cleanup", () => {
  afterEach(() => vi.useRealTimers());
  function hardware() {
    const track = { stop: vi.fn(), addEventListener: vi.fn() };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    const devices: any[] = [];
    vi.stubGlobal("MediaRecorder", class {
      static isTypeSupported() { return false; }
      state = "recording";
      mimeType = "audio/webm";
      ondataavailable: any;
      onstop: any;
      onerror: any;
      constructor() { devices.push(this); }
      start() {}
      stop() { this.state = "inactive"; }
    });
    return { track, devices };
  }
  it("releases a recording error immediately before endpointing", async () => {
    const { track, devices } = hardware();
    const { MicRecorder } = await import("./stt");
    const recorder = new MicRecorder();
    const interrupted = vi.fn();
    await recorder.start({ onInterrupted: interrupted });
    devices[0].onerror();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(interrupted).toHaveBeenCalledOnce();
    expect(recorder.recording).toBe(false);
  });
  it("returns the final chunk as soon as onstop arrives without an extra timer delay", async () => {
    const { track, devices } = hardware();
    const { MicRecorder } = await import("./stt");
    const recorder = new MicRecorder();
    await recorder.start();
    const stopped = recorder.stop();
    devices[0].ondataavailable({ data: new Blob(["last chunk"]) });
    devices[0].onstop();
    expect(await (await stopped)!.text()).toBe("last chunk");
    expect(track.stop).toHaveBeenCalledOnce();
    expect(devices[0].ondataavailable).toBeNull();
  });
  it("frees tracks within one second if WebView never emits onstop", async () => {
    vi.useFakeTimers();
    const { track } = hardware();
    const { MicRecorder } = await import("./stt");
    const recorder = new MicRecorder();
    await recorder.start();
    const stopped = recorder.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await stopped).toBeNull();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cancellation settles a pending stop and detaches late recorder events", async () => {
    const { track, devices } = hardware();
    const { MicRecorder } = await import("./stt");
    const recorder = new MicRecorder();
    await recorder.start();
    const stopped = recorder.stop();
    recorder.cancel();
    expect(await stopped).toBeNull();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(devices[0].onstop).toBeNull();
    expect(devices[0].onerror).toBeNull();
  });
});

it("uploads Persian with fa, deterministic decoding and the Persian spelling prompt", async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ text: "چراغو روشن کن" })));
  vi.stubGlobal("fetch", fetchMock);
  expect(await transcribe(new Blob(["voice"]), { groqKey: "test-key", language: "fa" })).toBe("چراغو روشن کن");
  const form = fetchMock.mock.calls[0][1]?.body as FormData;
  expect(form.get("model")).toBe("whisper-large-v3");
  expect(form.get("language")).toBe("fa");
  expect(form.get("temperature")).toBe("0");
  expect(form.get("prompt")).toBe("سلام نکس، گفتگوی فارسی با املای دقیق.");
});

it("does not send an empty recording to Groq", async () => {
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  await expect(transcribeWithGroq(new Blob(), "test-key", "", "fa")).rejects.toThrow("ضبط نشد");
  expect(fetchMock).not.toHaveBeenCalled();
});

vi.mock("./nativeSpeech", () => ({ transcribeNativeAudio: vi.fn(async () => "چراغو روشن کن") }));
const { transcribeNativeAudio } = await import("./nativeSpeech");

describe("authorized Android STT fallback", () => {
  beforeEach(() => vi.mocked(transcribeNativeAudio).mockClear());
  it.each([403, "network"])("falls back once on %s with independent Android consent", async status => {
    secure.set("cloudAudioConsentAndroid", "audio-transcription-v1");
    vi.stubGlobal("fetch", vi.fn(async () => {
      if (status === "network") throw new TypeError("network failed");
      return new Response("blocked", { status: Number(status) });
    }));
    const blob = new Blob(["voice"]);
    expect(await transcribe(blob, { groqKey: "test-key", language: "fa" })).toBe("چراغو روشن کن");
    expect(transcribeNativeAudio).toHaveBeenCalledTimes(1);
    expect(transcribeNativeAudio).toHaveBeenCalledWith(blob, "fa", expect.any(AbortSignal));
  });
  it("does not switch services without Android consent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("blocked", { status: 403 })));
    await expect(transcribe(new Blob(["voice"]), { groqKey: "key" })).rejects.toThrow("۴۰۳");
    expect(transcribeNativeAudio).not.toHaveBeenCalled();
  });
  it("does not hide a server error as a network fallback", async () => {
    secure.set("cloudAudioConsentAndroid", "audio-transcription-v1");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("failed", { status: 500 })));
    await expect(transcribe(new Blob(["voice"]), { groqKey: "key" })).rejects.toThrow("500");
    expect(transcribeNativeAudio).not.toHaveBeenCalled();
  });
  it("uses Android without Groq or Vertex keys when explicitly selected", async () => {
    secure.set("cloudAudioProvider", "android");
    secure.set("cloudAudioConsentAndroid", "audio-transcription-v1");
    expect(await transcribe(new Blob(["voice"]), {})).toBe("چراغو روشن کن");
    expect(transcribeNativeAudio).toHaveBeenCalledTimes(1);
  });
  it("does not fallback on cancellation", async () => {
    secure.set("cloudAudioConsentAndroid", "audio-transcription-v1");
    const abort = new AbortController(); abort.abort();
    await expect(transcribe(new Blob(["voice"]), { groqKey: "key", signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(transcribeNativeAudio).not.toHaveBeenCalled();
  });
});
