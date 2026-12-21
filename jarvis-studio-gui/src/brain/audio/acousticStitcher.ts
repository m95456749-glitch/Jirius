import { createProsodyBuffer, type ProsodyAssetName } from "./prosodyAssets";

const TOKEN = /\[(chuckle|breath|pause)\]/giu;
const chuckles: ProsodyAssetName[] = ["chuckle_warm_1", "chuckle_warm_2", "chuckle_ironic"];
let chuckleIndex = 0;

export type SpeakChunk = (text: string, signal: AbortSignal) => Promise<void>;

/** Serializes text and provisional audio cues. It never acquires native/system audio focus. */
export class AcousticStitcher {
  private queue: Promise<void> = Promise.resolve();
  private context?: AudioContext;
  private generation = 0;
  private activeController?: AbortController;

  constructor(private readonly speakChunk: SpeakChunk, private readonly contextFactory = () => new AudioContext()) {}

  enqueue(text: string, signal?: AbortSignal): Promise<void> {
    const generation = this.generation;
    const controller = new AbortController();
    this.activeController = controller;
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const run = async () => {
      try {
        this.assertActive(controller.signal, generation);
        const parts = tokenize(text);
        for (const part of parts) {
          this.assertActive(controller.signal, generation);
          if (part.kind === "text") {
            if (part.value.trim()) await this.speakChunk(part.value, controller.signal);
          } else if (part.kind === "pause") {
            await delay(220, controller.signal);
          } else {
            await this.play(part.asset, controller.signal, generation);
          }
        }
      } finally {
        signal?.removeEventListener("abort", abort);
        if (this.activeController === controller) this.activeController = undefined;
      }
    };
    this.queue = this.queue.catch(() => {}).then(run);
    return this.queue;
  }

  /** Invalidates queued work and stops currently playing samples immediately. */
  abort(): void {
    this.generation++;
    this.activeController?.abort();
    if (this.context && this.context.state !== "closed") void this.context.close().catch(() => {});
    this.context = undefined;
  }

  private assertActive(signal: AbortSignal, generation: number): void {
    if (signal.aborted || generation !== this.generation) throw new DOMException("Audio playback aborted", "AbortError");
  }

  private async play(asset: ProsodyAssetName, signal: AbortSignal, generation: number): Promise<void> {
    this.assertActive(signal, generation);
    const context = this.context ?? (this.context = this.contextFactory());
    if (context.state === "suspended") await context.resume();
    this.assertActive(signal, generation);
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = createProsodyBuffer(context, asset);
    gain.gain.value = 0.72; // conservative blend pending loudness-matched studio recordings
    source.connect(gain).connect(context.destination);
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => { try { source.stop(); } catch { /* already stopped */ } reject(new DOMException("Audio playback aborted", "AbortError")); };
      signal.addEventListener("abort", onAbort, { once: true });
      source.onended = () => { signal.removeEventListener("abort", onAbort); resolve(); };
      source.start();
    });
    this.assertActive(signal, generation);
  }
}

function tokenize(text: string): Array<{ kind: "text"; value: string } | { kind: "pause" } | { kind: "asset"; asset: ProsodyAssetName }> {
  const output: Array<{ kind: "text"; value: string } | { kind: "pause" } | { kind: "asset"; asset: ProsodyAssetName }> = [];
  let last = 0;
  TOKEN.lastIndex = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) output.push({ kind: "text", value: text.slice(last, index) });
    const type = match[1]!.toLowerCase();
    if (type === "pause") output.push({ kind: "pause" });
    else if (type === "breath") output.push({ kind: "asset", asset: "breath_sigh" });
    else {
      output.push({ kind: "asset", asset: chuckles[chuckleIndex++ % chuckles.length]! });
    }
    last = index + match[0].length;
  }
  if (last < text.length) output.push({ kind: "text", value: text.slice(last) });
  return output;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException("Audio playback aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Audio playback aborted", "AbortError")); }, { once: true });
  });
}
