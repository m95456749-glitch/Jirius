import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { endsOnJoiner, isNoiseTranscript, joinChain, normalizePersianTranscript, speechEnd, transcribe, transcribeWithGroq, transcribeWithVertex } from "./stt";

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

  it("ends 1.4 s after the speaker stops, not before", () => {
    const levels = [...room(5), ...talk(20), ...room(30)];
    expect(endsAt(levels)).toBe(5 + 20 - 1 + 14);
    expect(endOf(levels)).toEqual({ heard: true, silenceMs: 1400 });
  });
  it("hears a command that starts the instant the mic opens", () => {
    const at = endsAt([...talk(20), ...room(30)]);
    expect(at).toBeGreaterThanOrEqual(20 + 11);
    expect(at).toBeLessThanOrEqual(20 + 14);
  });
  it("waits through a short pause", () => {
    const first = [...room(5), ...talk(10), ...room(10), ...talk(10)];
    expect(endsAt([...first, ...room(30)])).toBeGreaterThan(first.length);
  });
  it("lets a first pause of 1.2 s go by, and waits 2 s once the speaker went on", () => {
    // "turn on the torch … and set an alarm" (2026-12-04): the 1.4 s window plus a word's
    // fade was borderline, and one cut pause ran half the chain.
    const levels = [...room(5), ...talk(10), ...room(12), ...talk(10), ...room(30)];
    expect(endsAt(levels)).toBe(5 + 10 + 12 + 10 - 1 + 20);
    expect(endOf(levels)).toEqual({ heard: true, silenceMs: 2000 });
  });
  it("after a resume, 1.2 s and 1.8 s pauses between the parts of a chain go by", () => {
    const parts = [
      ...room(5),
      ...talk(10),
      ...room(6), // a 600 ms breath, then the speaker goes on: a resume
      ...talk(10),
      ...room(12), // 1.2 s
      ...talk(10),
      ...room(18), // 1.8 s
      ...talk(10),
    ];
    expect(endsAt([...parts, ...room(30)])).toBe(parts.length - 1 + 20);
  });
  it("doesn't take a breath inside a phrase for a resume", () => {
    const parts = [...room(5), ...talk(10), ...room(3), ...talk(10)]; // 300 ms
    expect(endsAt([...parts, ...room(30)])).toBe(parts.length - 1 + 14);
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
    expect(endsAt([...settling, ...Array<number>(80).fill(0.0037)])).toBeGreaterThanOrEqual(79);
  });
  it("never ends on an analyser that reads only zeros", () => {
    expect(endsAt(Array<number>(200).fill(0))).toBe(-1);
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
