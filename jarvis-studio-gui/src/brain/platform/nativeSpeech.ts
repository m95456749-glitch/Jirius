import { invoke } from "@tauri-apps/api/core";
import { base64ToBytes, bytesToBase64 } from "../tools/base64";
import { hasCloudAudioConsent, getCloudAudioProvider, withCloudAudioRequest } from "./cloudAudioConsent";
import { loadSttSelection } from "./sttProviderSelector";
import { markLatency } from "./latencyTrace";
import { recordClockBridgeMarker } from "./clockBridge";

type State = { ok: boolean; done: boolean; listening?: boolean; text?: string; partial?: string; error?: string };
const call = (action: string, id: string, language = "fa", audio = "", followUp = false) =>
  invoke<State>("plugin:phone|native_speech", { action, id, language, audio, followUp });
const cancelled = () => new DOMException("Cancelled", "AbortError");

type CaptureState = { ok: boolean; id: string; done: boolean; listening?: boolean; speech?: boolean; speechStarted?: boolean; audio?: string; error?: string; elapsedRealtimeNanos?: number };
/** Where this capture came from. Explicit on start; anything else is "unknown", never guessed. */
export type CaptureSource = "wake" | "follow_up" | "manual" | "unknown";
const CAPTURE_SOURCES: ReadonlySet<string> = new Set(["wake", "follow_up", "manual"]);
export function safeCaptureSource(value: unknown): CaptureSource {
  return typeof value === "string" && CAPTURE_SOURCES.has(value) ? (value as CaptureSource) : "unknown";
}
const captureCall = (action: string, id: string, extra: Record<string, unknown> = {}) =>
  invoke<CaptureState>(`plugin:phone|${action}_capture`, { id, ...extra });

/** Independent AudioRecord capture. Its bytes go only to the explicitly selected STT provider. */
export class NativeAudioMicRecorder {
  /** True once the native VAD has detected speech in this capture, while it is still running. */
  heardSpeech = false;
  private id = "";
  private timer?: ReturnType<typeof setTimeout>;
  private cancelled = false;
  private completed = false;
  private finalAudio?: string;
  private finalError = "";
  private onEnd?: (end: { heard: boolean; silenceMs: number }) => void;
  private pollInFlight = false;
  async start({ onReady, source }: { onReady?: () => void; source?: CaptureSource } = {}) {
    this.cancelled = false; this.completed = false; this.finalAudio = undefined; this.finalError = ""; this.heardSpeech = false;
    this.id = crypto.randomUUID();
    // One bridge marker per start: the invoke round trip brackets the native elapsedRealtimeNanos.
    const jsBeforeMs = performance.now();
    const state = await captureCall("start", this.id, { source: safeCaptureSource(source) });
    recordClockBridgeMarker({ jsBeforeMs, jsAfterMs: performance.now(), nativeElapsedNs: state.elapsedRealtimeNanos });
    if (!state.ok || state.error) throw new Error(state.error || "AudioRecord capture could not start.");
    onReady?.();
    this.schedulePoll();
  }
  private schedulePoll() {
    if (this.cancelled || this.completed || this.pollInFlight) return;
    this.timer = setTimeout(async () => {
      this.pollInFlight = true;
      try {
        const state = await captureCall("poll", this.id);
        if (!state.ok || state.error) throw new Error(state.error || "AudioRecord capture failed.");
        if (state.speechStarted === true) this.heardSpeech = true;
        if (state.done) {
          this.completed = true;
          this.finalError = state.error || "";
          this.onEnd?.({ heard: state.speech === true, silenceMs: 2_000 });
          return;
        }
      } catch (error: unknown) {
        this.completed = true; this.finalError = String((error as Error)?.message || error);
        this.onEnd?.({ heard: false, silenceMs: 0 });
        return;
      } finally { this.pollInFlight = false; }
      this.schedulePoll();
    }, 100);
  }
  onSpeechEnd(callback: (end: { heard: boolean; silenceMs: number }) => void) {
    this.onEnd = callback;
    if (this.completed) callback({ heard: !this.finalError, silenceMs: this.finalError ? 0 : 2_000 });
  }
  async stop(): Promise<Blob> {
    if (this.cancelled) throw cancelled();
    if (this.timer) clearTimeout(this.timer);
    const state = await captureCall("stop", this.id);
    this.completed = true; this.finalAudio = state.audio || ""; this.finalError = state.error || "";
    if (!state.ok || this.finalError) throw new Error(this.finalError || "AudioRecord capture could not stop.");
    if (!state.speech || !this.finalAudio) return Object.assign(new Blob([], { type: "audio/wav" }), { audioRecordCapture: true });
    return Object.assign(new Blob([base64ToBytes(this.finalAudio)], { type: "audio/wav" }), { audioRecordCapture: true });
  }
  async cancel() {
    this.cancelled = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.id) await captureCall("cancel", this.id).catch(() => {});
    this.onEnd = undefined;
  }
  async release() { await this.cancel(); }
}

export async function authorizeNativeSpeech() {
  const [provider, selection, consent] = await Promise.all([
    getCloudAudioProvider(), loadSttSelection(), hasCloudAudioConsent("android"),
  ]);
  const validExplicitDestination = provider === "android" || provider === "groq" || provider === "google";
  if ((!validExplicitDestination && selection.provider !== "android") || !consent)
    throw new Error("اجازهٔ جداگانهٔ Android Native (Google) را در تنظیمات صدا فعال کنید؛ این موتور ممکن است صوت را آنلاین پردازش کند.");
}

/** Native callbacks are exposed as both an event and this request-scoped poll state.
 * Polling works even on WebViews where plugin events are not delivered reliably. */
async function recognize(action: "start" | "audio", language: string, audio: string,
  signal: AbortSignal, onPartial?: (text: string) => void, onStarted?: (id: string) => void, followUp = false,
  onReady?: () => void): Promise<string> {
  await authorizeNativeSpeech();
  markLatency("stt_req");
  if (signal.aborted) throw cancelled();
  const id = crypto.randomUUID();
  const abort = () => { void call("cancel", id).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    let state = await call(action, id, language, audio, followUp);
    if (!state.ok || state.error) throw new Error(state.error || "Android STT unavailable");
    onStarted?.(id);
    let readyNotified = false;
    const notifyReady = () => {
      if (readyNotified || state.listening !== true) return;
      readyNotified = true;
      onReady?.();
    };
    notifyReady();
    const deadline = Date.now() + 37_000;
    while (true) {
      if (signal.aborted) throw cancelled();
      if (!state.ok) throw new Error(state.error || "Android STT unavailable");
      if (state.error) throw new Error(state.error);
      notifyReady();
      if (state.partial) markLatency("vad_first_voice");
      onPartial?.(state.partial || "");
      if (state.done) { markLatency("stt_resp"); return state.text || ""; }
      if (Date.now() > deadline) throw new Error("مهلت تشخیص گفتار Android تمام شد.");
      await new Promise<void>((resolve, reject) => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); resolve(); };
        const stop = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); reject(cancelled()); };
        const timer = setTimeout(done, 100);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
      });
      state = await call("poll", id);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    await call("cancel", id).catch(() => {});
  }
}

/** Feed the SAME recording to Android 13+; never silently open a second microphone.
 * Android's selected service must support EXTRA_AUDIO_SOURCE (not all vendors do).
 * Decode locally; no alternative cloud API or key is involved. */
export async function transcribeNativeAudio(blob: Blob, language: string, signal?: AbortSignal): Promise<string> {
  return withCloudAudioRequest(signal, async active => {
    await authorizeNativeSpeech();
    if (!blob.size) throw new Error("صدایی ضبط نشد.");
    if (blob.size > 8 * 1024 * 1024) throw new Error("فایل صوتی بیش از حد بزرگ است.");
    const context = new AudioContext();
    let buffer: AudioBuffer;
    try { buffer = await context.decodeAudioData(await blob.arrayBuffer()); }
    finally { await context.close(); }
    if (active.aborted) throw cancelled();
    if (buffer.duration > 60) throw new Error("ضبط برای تشخیص بومی بیش از حد طولانی است.");
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration * 16000)), 16000);
    const source = offline.createBufferSource(); source.buffer = buffer; source.connect(offline.destination); source.start();
    const rendered = await offline.startRendering();
    if (active.aborted) throw cancelled();
    const samples = rendered.getChannelData(0);
    const bytes = new Uint8Array(samples.length * 2), view = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), true);
    return recognize("audio", language, bytesToBase64(bytes), active);
  });
}

/** MicRecorder-compatible foreground path. Results aren't re-uploaded or treated
 * as commands until onResults; partials are display-only. */
export class NativeMicRecorder {
  private abort?: AbortController;
  private result?: Promise<string>;
  private id?: string;
  private stopRequested = false;
  private final = false;
  private heard = false;
  private onEnd?: (end: { heard: boolean; silenceMs: number }) => void;
  constructor(private language = "fa", private partial?: (text: string) => void) {}
  async start({ followUp = false, onReady }: { followUp?: boolean; onReady?: () => void } = {}) {
    this.abort = new AbortController(); this.final = false; this.heard = false; this.stopRequested = false;
    let readyResolve!: () => void;
    let readyReject!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    // Do not consume a pending wake until the native start command is acknowledged.
    markLatency("stt_req");
    this.result = withCloudAudioRequest(this.abort.signal, signal => recognize("start", this.language, "", signal,
      text => this.partial?.(text), id => { this.id = id; readyResolve(); if (this.stopRequested) void call("stop", id).catch(() => {}); }, followUp, onReady));
    // Attach rejection handler immediately; stop() remains the owner of the error.
    void this.result.then(text => {
      markLatency("stt_resp");
      markLatency("vad_endpoint");
      this.heard = !!text; this.final = true; this.onEnd?.({ heard: !!text, silenceMs: 1000 });
    }, error => {
      markLatency("stt_resp");
      markLatency("vad_endpoint");
      readyReject(error); this.final = true; this.heard = true; this.onEnd?.({ heard: true, silenceMs: 0 });
    });
    await ready;
  }
  onSpeechEnd(callback: (end: { heard: boolean; silenceMs: number }) => void) {
    this.onEnd = callback;
    if (this.final) callback({ heard: this.heard, silenceMs: 1000 });
  }
  async stop(): Promise<Blob> {
    this.stopRequested = true;
    try {
      if (this.id && !this.final) await call("stop", this.id);
      return Object.assign(new Blob(["native"]), { nativeTranscript: await this.result || "" });
    }
    catch (error) { return Object.assign(new Blob(["native"]), { nativeError: error }); }
  }
  cancel() { this.onEnd = undefined; this.abort?.abort(); }
  async release() {
    const id = this.id;
    this.cancel();
    await this.result?.catch(() => {});
    if (id) await call("cancel", id).catch(() => {});
  }
}
