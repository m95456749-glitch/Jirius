/* Experimental local Vosk WASM transcription for the foreground conversation build.
 * The model URL is fixed to an app-bundled asset: no cloud STT fallback. */
import { Model } from "vosk-browser";

const MODEL_URL = new URL("vosk/fa-model.tar.gz", document.baseURI).href;
const SAMPLE_RATE = 16_000;
const TIMEOUT_MS = 120_000;
let modelPromise: Promise<Model> | undefined;
let cancelModelLoad: (() => void) | undefined;

/** End the current worker, including an initialization which has not yet completed. */
export function releaseVoskOffline(): void {
  const old = modelPromise;
  modelPromise = undefined;
  cancelModelLoad?.();
  if (old) void old.then((model) => { try { model.terminate(); } catch { /* already gone */ } }, () => {});
}

function abortError(): DOMException { return new DOMException("Cancelled", "AbortError"); }
function waitFor<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const cancel = () => { cleanup(); reject(abortError()); };
    const cleanup = () => signal?.removeEventListener("abort", cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    promise.then((result) => { cleanup(); resolve(result); }, (error) => { cleanup(); reject(error); });
  });
}

function loadModel(): Promise<Model> {
  if (modelPromise) return modelPromise;
  const pending = new Promise<Model>((resolve, reject) => {
    let model: Model;
    try { model = new Model(MODEL_URL, -1); } catch (error) { reject(error); return; }
    let done = false;
    const cancel = () => finish("Offline Vosk model loading cancelled.");
    const finish = (error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (cancelModelLoad === cancel) cancelModelLoad = undefined;
      if (error) {
        // vosk-browser 0.0.8's terminate message dereferences a missing model during
        // failed initialization; terminate its pinned Worker directly in that case.
        try { (model as unknown as { worker: Worker }).worker.terminate(); } catch { /* already gone */ }
        reject(new Error(error));
      } else resolve(model);
    };
    const timer = setTimeout(() => finish("Offline Vosk model loading timed out."), TIMEOUT_MS);
    cancelModelLoad = cancel;
    model.on("load", (message) => finish(message.event === "load" && message.result ? undefined : "Offline Vosk model could not be loaded."));
    model.on("error", (message) => finish(message.event === "error" && message.error ? message.error : "Offline Vosk model initialization failed."));
  });
  modelPromise = pending;
  void pending.catch(() => { if (modelPromise === pending) modelPromise = undefined; });
  return pending;
}

type Recognizer = InstanceType<Model["KaldiRecognizer"]>;
type RecognitionResult = { text?: string; partial?: string };

// Register before posting, and wait for the acknowledgement of each audio chunk;
// only then ask for FinalResult, so a prior segment cannot be mistaken for it.
function recognitionEvent(recognizer: Recognizer, action: () => void, signal?: AbortSignal): Promise<{ kind: string; result: RecognitionResult }> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      for (const type of ["result", "partialresult", "error"]) recognizer.removeEventListener(type, onEvent);
    };
    const cancel = () => { cleanup(); reject(abortError()); };
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      cleanup();
      if (event.type === "error") reject(new Error(detail?.error || "Offline recognition failed."));
      else resolve({ kind: event.type, result: detail?.result ?? {} });
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error("Offline recognition timed out.")); }, TIMEOUT_MS);
    for (const type of ["result", "partialresult", "error"]) recognizer.addEventListener(type, onEvent);
    signal?.addEventListener("abort", cancel, { once: true });
    try { action(); } catch (error) { cleanup(); reject(error); }
  });
}

async function pcm16k(blob: Blob, signal?: AbortSignal): Promise<Float32Array> {
  const AudioContextClass = window.AudioContext;
  if (!AudioContextClass || !window.OfflineAudioContext) throw new Error("Audio decoding is unavailable on this device.");
  const context = new AudioContextClass();
  try {
    const bytes = await waitFor(blob.arrayBuffer(), signal);
    const decoded = await waitFor(context.decodeAudioData(bytes), signal);
    if (!decoded.length || decoded.duration > 31) throw new Error("Invalid recording duration.");
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * SAMPLE_RATE), SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const resampled = await waitFor(offline.startRendering(), signal);
    return resampled.getChannelData(0);
  } finally { await context.close().catch(() => {}); }
}

export async function transcribeVoskOffline(blob: Blob, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw abortError();
  const [samples, model] = await Promise.all([pcm16k(blob, signal), waitFor(loadModel(), signal)]);
  if (signal?.aborted) throw abortError();
  const recognizer = new model.KaldiRecognizer(SAMPLE_RATE);
  const segments: string[] = [];
  try {
    for (let offset = 0; offset < samples.length; offset += 8000) {
      const chunk = samples.subarray(offset, Math.min(offset + 8000, samples.length));
      const event = await recognitionEvent(recognizer, () => recognizer.acceptWaveformFloat(chunk, SAMPLE_RATE), signal);
      if (event.kind === "result" && event.result.text?.trim()) segments.push(event.result.text.trim());
    }
    const final = await recognitionEvent(recognizer, () => recognizer.retrieveFinalResult(), signal);
    if (final.kind !== "result") throw new Error("Offline recognizer returned no final result.");
    if (final.result.text?.trim()) segments.push(final.result.text.trim());
    return segments.join(" ");
  } finally { recognizer.remove(); }
}
