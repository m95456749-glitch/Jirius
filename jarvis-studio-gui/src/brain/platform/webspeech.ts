/* Native Android TTS bridge.
 *
 * Device TextToSpeech is the default. Optional Gemini and Edge paths are separately
 * purpose-consented, stream native audio to Android AudioTrack, and share native STOP,
 * completion polling, audio-focus ownership and wake-microphone pause/resume.
 *
 * Implements platform/index.ts `TextToSpeech`. `speak()` resolves when the utterance
 * finishes, errors, or a length-based safety timeout fires (so the caller's
 * "speaking" status can never get stuck — e.g. in a headless browser with no voices).
 */

import { invoke } from "@tauri-apps/api/core";
import type { SpeechOptions, SpeechTextStream, TextToSpeech } from "./index";
import { inTauri } from "../tools/httpClient";
import { bytesToBase64 } from "../tools/base64";
import { hasGeminiTtsConsent, withGeminiTtsAuthorization } from "./geminiTtsConsent";
import { hasEdgeTtsConsent, withEdgeTtsAuthorization } from "./edgeTtsConsent";
import { splitTtsText, streamGeminiTtsAudio } from "../tts/geminiTts";
import { prepareTtsSegments, prepareTtsText } from "../formatting";
import {
  normalizeEnglishTechnicalTermsForPersianTts,
  normalizeForTts,
} from "../pronunciationNormalizer";
import { SpeechSentenceBuffer } from "../tts/sentenceBuffer";
import { markLatency } from "./latencyTrace";
import { getLanguage } from "../../i18n";
import { speechLanguageTag, type AppLanguage } from "../language";

/** Identifies a reply-playback failure so voice input can continue without hiding other errors. */
export class EdgeTtsFailure extends Error {
  readonly edgeTtsFailure = true;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "EdgeTtsFailure";
  }
}

/** The native TTS engine's language state, as pollSpeaking reports it. */
export interface TtsStatus {
  speaking: boolean;
  language: string | null;
  /** "available" | "unavailable" | "unknown" — whether the engine has the wanted voice. */
  status: string;
}

function synth(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window
    ? window.speechSynthesis
    : null;
}

// A successful command means accepted, not spoken: poll completion/error separately.
async function nativeSpeak(text: string, options: SpeechOptions = {}): Promise<void> {
  const payload: Record<string, string> = {
    text,
    language: options.language || getLanguage(),
  };
  if (options.engine === "edge") payload.engine = "edge";
  if (options.voice) payload.voice = options.voice;
  const result = (await invoke("plugin:phone|speak", payload)) as
    { ok?: boolean; summary?: string } | undefined;
  if (result?.ok === false)
    throw new Error(result.summary || "Android speech request was rejected.");
}

// Real completion, polled the same reliable way wake-word detections are (the Tauri
// event/Channel bridge drops callbacks on this device — see wakeword.ts). `estimateMs`
// remains only as a safety-net ceiling in case the native UtteranceProgressListener
// never fires on some OEM TTS engine; it used to be the ONLY signal, which let the
// "speaking" status (and anything gated on it, like the phone-control STOP banner)
// disappear early on longer replies whose real duration ran past the guess.
let stopCurrent: (() => void) | null = null;
let cloudSpeechAbort: AbortController | null = null;

/** Bumped by every stop() (and every speak()). A STOP that lands while the native speak
 *  call is still in flight finds no `stopCurrent` to cut short, and the wait that started
 *  after it would never see speech begin: it sat out the whole length ceiling (minutes)
 *  with the turn still busy, so the next request was ignored. */
let generation = 0;
// Serialize only native commands (not playback). A late completion of an old speak
// must never issue STOP after a newer utterance has already started.
let nativeCommands: Promise<void> = Promise.resolve();
function queueNative<T>(command: () => Promise<T>): Promise<T> {
  const result = nativeCommands.then(command, command);
  nativeCommands = result.then(
    () => {},
    () => {},
  );
  return result;
}
/**
 * Ceiling for how long an utterance could possibly take.
 *
 * This is ONLY a backstop for an OEM engine whose UtteranceProgressListener never
 * fires — `pollNativeSpeaking` is the real completion signal. It was capped at 30s,
 * which is shorter than the actual speech for anything past ~530 characters: the
 * timer fired mid-sentence, resolved speak(), and tore down the poller, so
 * "speaking" went false while Android was still talking — the exact early-drop the
 * polling was added to fix. A 1500-char reply takes ~100s and got cut at 30.
 *
 * 55ms/char is also optimistic (that's ~18 chars/sec; Android's default English
 * voice runs nearer 14), so the rate is relaxed too and the cap raised well clear of
 * any plausible reply.
 */
function estimateMs(text: string): number {
  // Leave time for cold engine initialization even for a short greeting.
  return Math.min(180000, Math.max(30000, 10000 + text.length * 160));
}
function estimateEdgeMs(text: string): number {
  // Network synthesis and MP3 decoding add latency beyond the on-device engine.
  return Math.min(900000, Math.max(45000, 30000 + text.length * 220));
}
async function pollNativeSpeaking(): Promise<{ speaking: boolean; error?: string } | null> {
  try {
    const st = (await invoke("plugin:phone|poll_speaking")) as {
      speaking?: boolean;
      tts_error?: string;
    };
    return typeof st?.speaking === "boolean"
      ? { speaking: st.speaking, error: st.tts_error }
      : null;
  } catch {
    return null; // A bridge failure is not proof that speech finished.
  }
}

/** Tell the native engine which language to read in (no-op off-device). The speak call
 *  passes the language too, so this is for configuring it before the first utterance. */
export async function setTtsLanguage(language: AppLanguage): Promise<void> {
  if (!inTauri()) return;
  try {
    await invoke("plugin:phone|set_tts_language", { language });
  } catch {
    /* ignore: the next speak() carries the language as well */
  }
}

/** The native engine's full TTS state (speaking + the wanted language's availability). */
export async function pollTtsStatus(): Promise<TtsStatus> {
  try {
    const st = (await invoke("plugin:phone|poll_speaking")) as Partial<TtsStatus> & {
      tts_language?: string;
      tts_language_status?: string;
    };
    return {
      speaking: Boolean(st?.speaking),
      language: st?.tts_language ?? st?.language ?? null,
      status: st?.tts_language_status ?? st?.status ?? "unknown",
    };
  } catch {
    return { speaking: false, language: null, status: "unknown" };
  }
}
const SPEAK_POLL_MS = 150;

/** True when the WebView actually has a usable TTS voice. */
export function ttsAvailable(): boolean {
  const s = synth();
  if (!s) return false;
  try {
    return s.getVoices().length > 0;
  } catch {
    return false;
  }
}

/** Prefer a natural voice for the app language (fa-IR by default) when one is installed. */
function pickVoice(
  s: SpeechSynthesis,
  language: AppLanguage = getLanguage(),
): SpeechSynthesisVoice | null {
  const voices = s.getVoices();
  if (!voices.length) return null;
  const tag = speechLanguageTag(language);
  const prefix = tag.slice(0, 2).toLowerCase();
  const mine = voices.filter((v) =>
    (v.lang || "").toLowerCase().replace("_", "-").startsWith(prefix),
  );
  const pool = mine.length ? mine : voices;
  return pool.find((v) => /natural|google|neural|enhanced/i.test(v.name)) ?? pool[0];
}

/** Stop and wait for the Android player before granting the microphone.
 * A failed native STOP is not evidence that playback is silent; fail closed. */
export async function stopTtsForCapture(): Promise<boolean> {
  generation++;
  cloudSpeechAbort?.abort();
  cloudSpeechAbort = null;
  if (stopCurrent) stopCurrent();
  if (inTauri()) {
    try {
      await queueNative(() => invoke("plugin:phone|stop_speaking"));
      return true;
    } catch {
      return false;
    }
  }
  try {
    synth()?.cancel();
    return true;
  } catch {
    return false;
  }
}

const PCM_BATCH_BYTES = 12_000; // 250 ms of 24 kHz mono signed 16-bit PCM.

function checkedResponse(response: unknown, fallback: string): void {
  const result = response as { ok?: boolean; summary?: string } | undefined;
  if (result?.ok === false) throw new Error(result.summary || fallback);
}

async function waitForNativeSpeech(
  clean: string,
  mine: number,
  signal?: AbortSignal,
  provider = "Gemini",
  timeoutMs = estimateMs(clean),
  onFirstAudio?: (at: number) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(safetyTimer);
      clearInterval(poller);
      signal?.removeEventListener("abort", onAbort);
      if (stopCurrent === stop) stopCurrent = null;
      markLatency("tts_turn_end");
      if (error) reject(error);
      else resolve();
    };
    const stop = () => finish();
    const onAbort = () => {
      if (mine !== generation) {
        finish();
        return;
      }
      // Consent revocation must silence an already-buffered cloud utterance too.
      void queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {})).finally(() =>
        finish(new Error(`${provider} TTS was stopped because its separate consent changed.`)),
      );
    };
    // A timeout is not proof that playback completed: stop and report it.
    const safetyTimer = setTimeout(() => {
      void queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
      finish(new Error("Android speech playback timed out."));
    }, timeoutMs);
    let firstAudioReported = false;
    const poller = setInterval(() => {
      void pollNativeSpeaking().then((state) => {
        if (settled || !state) return;
        if (state.error) finish(new Error(state.error));
        else if (state.speaking) {
          if (!firstAudioReported) {
            firstAudioReported = true;
            markLatency("tts_first_frame");
            try {
              onFirstAudio?.(Date.now());
            } catch {
              /* diagnostics only */
            }
          }
        } else finish();
      });
    }, SPEAK_POLL_MS);
    stopCurrent = stop;
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function speakWithGemini(clean: string, options: SpeechOptions, mine: number): Promise<void> {
  const controller = new AbortController();
  cloudSpeechAbort = controller;
  let began = false;
  let sentAudio = false;
  // Keep the JS-side PCM buffer bounded too. One incomplete byte may carry over
  // between provider deltas; all complete frames are flushed in fixed-size batches.
  let pending: Uint8Array<ArrayBufferLike> = new Uint8Array(PCM_BATCH_BYTES);
  let pendingBytes = 0;
  let carryByte: number | null = null;
  let activeSignal: AbortSignal = controller.signal;
  const language = options.language === "en" ? "en" : "fa";
  const assertCurrent = () => {
    if (mine !== generation || activeSignal.aborted)
      throw new DOMException("Cancelled", "AbortError");
  };
  const beginPlayback = async () => {
    if (began) return;
    assertCurrent();
    const response = await queueNative(() => invoke("plugin:phone|begin_pcm_speech", { language }));
    checkedResponse(response, "Android PCM playback could not start.");
    began = true;
  };
  const writeAudio = async (bytes: Uint8Array) => {
    if (!bytes.length) return;
    if (bytes.length % 2 !== 0) throw new Error("Gemini TTS returned an incomplete PCM frame.");
    assertCurrent();
    const response = await queueNative(() =>
      invoke("plugin:phone|write_pcm_speech", {
        audioBase64: bytesToBase64(bytes),
      }),
    );
    checkedResponse(response, "Android PCM playback rejected an audio chunk.");
    sentAudio = true;
  };
  const appendAudio = async (audio: Uint8Array) => {
    let offset = 0;
    if (carryByte !== null && audio.length) {
      pending[pendingBytes++] = carryByte;
      pending[pendingBytes++] = audio[offset++];
      carryByte = null;
    }
    const completeEnd = audio.length - ((audio.length - offset) % 2);
    while (offset < completeEnd) {
      const count = Math.min(PCM_BATCH_BYTES - pendingBytes, completeEnd - offset);
      pending.set(audio.subarray(offset, offset + count), pendingBytes);
      pendingBytes += count;
      offset += count;
      if (pendingBytes === PCM_BATCH_BYTES) {
        await beginPlayback();
        await writeAudio(pending);
        pending = new Uint8Array(PCM_BATCH_BYTES);
        pendingBytes = 0;
      }
    }
    if (offset < audio.length) carryByte = audio[offset];
  };

  try {
    await withGeminiTtsAuthorization(controller.signal, async (authorizedSignal) => {
      activeSignal = authorizedSignal;
      assertCurrent();
      for (const text of splitTtsText(clean)) {
        for await (const audio of streamGeminiTtsAudio({
          apiKey: options.apiKey || "",
          text,
          language,
          voice: "Kore",
          signal: authorizedSignal,
        })) {
          assertCurrent();
          await appendAudio(audio);
        }
      }
      if (carryByte !== null) throw new Error("Gemini TTS ended on an incomplete PCM frame.");
      if (pendingBytes % 2 !== 0) throw new Error("Gemini TTS ended on an incomplete PCM frame.");
      if (pendingBytes) {
        await beginPlayback();
        await writeAudio(pending.slice(0, pendingBytes));
      }
      if (!began || !sentAudio) throw new Error("Gemini TTS did not return playable audio.");
      assertCurrent();
      checkedResponse(
        await queueNative(() => invoke("plugin:phone|finish_pcm_speech")),
        "Android PCM playback did not accept the final audio chunk.",
      );
      // Keep the authorization active until playback finishes: revoking consent
      // during playback aborts the native stream as well as any network request.
      await waitForNativeSpeech(
        clean,
        mine,
        authorizedSignal,
        "Gemini",
        estimateMs(clean),
        options.onFirstAudio,
      );
    });
  } catch (error) {
    if (mine !== generation) return; // STOP/replacement already owns native cleanup.
    if (began) await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
    throw error;
  } finally {
    if (cloudSpeechAbort === controller) cloudSpeechAbort = null;
  }
}

/** Open the Edge socket while the user is still speaking. Nothing is sent: the native side
 *  checks consent itself and the reply text only travels once synthesis starts. */
export function prewarmEdgeSpeech(_options: SpeechOptions = {}): void {
  if (!inTauri()) return;
  const language = "fa" as const;
  void queueNative(() =>
    invoke("plugin:phone|edge_speech_stream", {
      action: "prewarm",
      text: "",
      language,
      voice: "fa-IR-DilaraNeural",
    }),
  ).catch(() => {});
}

async function speakWithEdge(clean: string, options: SpeechOptions, mine: number): Promise<void> {
  const controller = new AbortController();
  cloudSpeechAbort = controller;
  let began = false;
  let activeSignal: AbortSignal = controller.signal;
  const language = options.language === "en" ? "en" : "fa";
  const assertCurrent = () => {
    if (mine !== generation || activeSignal.aborted)
      throw new DOMException("Cancelled", "AbortError");
  };

  try {
    await withEdgeTtsAuthorization(controller.signal, async (authorizedSignal) => {
      activeSignal = authorizedSignal;
      assertCurrent();
      // If consent is revoked while the native command is still being accepted, queue STOP
      // behind it. Once playback polling begins, waitForNativeSpeech owns this cancellation.
      const stopWhileStarting = () => {
        if (mine === generation)
          void queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
      };
      authorizedSignal.addEventListener("abort", stopWhileStarting, { once: true });
      try {
        await queueNative(() =>
          nativeSpeak(clean, {
            engine: "edge",
            language: options.voice === "en-US-EmmaMultilingualNeural" ? "en" : language,
            voice: options.voice ?? "fa-IR-DilaraNeural",
          }),
        );
      } finally {
        authorizedSignal.removeEventListener("abort", stopWhileStarting);
      }
      began = true;
      assertCurrent();
      // Keep authorization through playback so consent revocation silences buffered PCM too.
      await waitForNativeSpeech(
        clean,
        mine,
        authorizedSignal,
        "Microsoft Edge",
        estimateEdgeMs(clean),
        options.onFirstAudio,
      );
    });
  } catch (error) {
    if (mine !== generation) return;
    if (began && !activeSignal.aborted)
      await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw error instanceof EdgeTtsFailure ? error : new EdgeTtsFailure(error);
  } finally {
    if (cloudSpeechAbort === controller) cloudSpeechAbort = null;
  }
}

async function beginEdgeSpeechStream(
  options: SpeechOptions,
  parentSignal?: AbortSignal,
): Promise<(SpeechTextStream & { hasDispatched(): boolean }) | null> {
  if (!inTauri() || options.engine !== "edge") return null;

  const mine = ++generation;
  if (stopCurrent) stopCurrent();
  const previousCloud = cloudSpeechAbort;
  if (previousCloud) {
    previousCloud.abort();
    cloudSpeechAbort = null;
    await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
  }
  if (mine !== generation || parentSignal?.aborted) return null;

  const language: AppLanguage = options.language === "en" ? "en" : "fa";
  // Match speak(): live streams use the pinned voice for their language rather than
  // forwarding a stale/user-selected Persian voice that the non-streaming path ignores.
  const voice = language === "en" ? "en-US-EmmaMultilingualNeural" : "fa-IR-DilaraNeural";
  const controller = new AbortController();
  const abortParent = () => controller.abort();
  parentSignal?.addEventListener("abort", abortParent, { once: true });
  if (parentSignal?.aborted) controller.abort();
  cloudSpeechAbort = controller;

  let readyResolve!: () => void;
  let readyReject!: (reason: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let doneResolve!: () => void;
  const done = new Promise<void>((resolve) => {
    doneResolve = resolve;
  });
  let authorizedSignal: AbortSignal = controller.signal;
  let authError: unknown;
  let started = false;
  let finished = false;
  let cancelled = false;
  let streamError: unknown;
  let dispatched = false;
  let writes: Promise<void> = Promise.resolve();
  let nativeCancel: Promise<void> | null = null;
  // Stream only at real sentence boundaries; never invent a word-count cutoff.
  const buffer = new SpeechSentenceBuffer(language);
  let liveText = "";

  const authorization = withEdgeTtsAuthorization(controller.signal, async (signal) => {
    authorizedSignal = signal;
    const revoke = () => controller.abort();
    signal.addEventListener("abort", revoke, { once: true });
    if (signal.aborted) revoke();
    readyResolve();
    markLatency("tts_connect");
    try {
      await done;
    } finally {
      signal.removeEventListener("abort", revoke);
    }
  }).catch((error: unknown) => {
    authError = error;
    readyReject(error);
    doneResolve();
  });

  const cleanup = () => {
    parentSignal?.removeEventListener("abort", abortParent);
    controller.signal.removeEventListener("abort", onAbort);
    if (cloudSpeechAbort === controller) cloudSpeechAbort = null;
    if (stopCurrent === stopStream) stopCurrent = null;
  };

  const stopNative = (): Promise<void> => {
    if (nativeCancel) return nativeCancel;
    nativeCancel = queueNative(async () => {
      const response = await invoke("plugin:phone|edge_speech_stream", {
        action: "cancel",
        text: "",
        language,
        voice,
      });
      checkedResponse(response, "Edge TTS stream could not be stopped.");
    }).then(
      () => {},
      () => {},
    );
    return nativeCancel;
  };

  const onAbort = () => {
    cancelled = true;
    doneResolve();
    if (started) void stopNative();
  };
  controller.signal.addEventListener("abort", onAbort, { once: true });
  if (controller.signal.aborted) onAbort();

  const stopStream = () => {
    void cancelStream();
  };
  const enqueue = (text: string) => {
    if (!text || cancelled || finished) return;
    // Conservatively record dispatch before the asynchronous native IPC settles: a
    // rejected invocation does not prove that the native queue did not accept it.
    dispatched = true;
    writes = writes
      .then(async () => {
        if (streamError) throw streamError;
        if (cancelled || mine !== generation || authorizedSignal.aborted)
          throw new DOMException("Cancelled", "AbortError");
        const action = started ? "append" : "start";
        const response = await queueNative(() =>
          invoke("plugin:phone|edge_speech_stream", {
            action,
            text: normalizeForTts(text),
            language,
            voice,
          }),
        );
        checkedResponse(response, "Edge TTS stream rejected a sentence.");
        started = true;
        markLatency("decode_enqueue");
      })
      .catch((error: unknown) => {
        streamError = error;
      });
  };

  const cancelStream = async () => {
    if (finished && !started) return;
    finished = true;
    cancelled = true;
    buffer.reset();
    controller.abort();
    await writes;
    if (started) await stopNative();
    doneResolve();
    await authorization;
    cleanup();
  };

  try {
    await ready;
  } catch {
    controller.abort();
    doneResolve();
    await authorization;
    cleanup();
    return null;
  }
  if (authError || cancelled || mine !== generation) {
    await cancelStream();
    return null;
  }
  cloudSpeechAbort = controller;
  stopCurrent = stopStream;

  return {
    // Default callers remain review-gated. Explicit live voice callers receive
    // only tool-free single-route prose, never function/tool argument deltas.
    push(delta: string): boolean {
      if (finished || cancelled || !delta) return false;
      if (!options.liveDeltas) return false;
      liveText += delta;
      const chunks = buffer.push(delta);
      if (chunks.length) markLatency("buffer_first_emit");
      for (const chunk of chunks) enqueue(chunk);
      return true;
    },
    reset() {
      if (finished || cancelled) return;
      if (liveText) {
        void cancelStream();
        return;
      }
      buffer.reset();
    },
    async finish(finalText: string) {
      if (finished || cancelled) return;
      const final = finalText.trim();
      // The caller supplies the final, displayed, reviewed answer, never speculative
      // text. Rebuild from that authoritative answer even after a route/reset/recheck.
      const clean = prepareTtsText(normalizeForTts(finalText), language);
      if (options.liveDeltas && liveText) {
        if (!final.startsWith(liveText.trim())) {
          await cancelStream();
          throw new Error("Streamed answer was revised; playback stopped without replay.");
        }
        for (const chunk of buffer.push(final.slice(liveText.length))) enqueue(chunk);
      } else {
        buffer.reset();
        for (const chunk of buffer.push(clean)) enqueue(chunk);
      }
      for (const chunk of buffer.finish()) enqueue(chunk);
      await writes;
      if (streamError) {
        await cancelStream();
        if (streamError instanceof DOMException && streamError.name === "AbortError") throw streamError;
        throw streamError instanceof EdgeTtsFailure ? streamError : new EdgeTtsFailure(streamError);
      }
      if (!started) {
        finished = true;
        doneResolve();
        await authorization;
        cleanup();
        if (final && mine === generation && !parentSignal?.aborted)
          await webSpeechTTS.speak(finalText, options);
        return;
      }
      const response = await queueNative(() =>
        invoke("plugin:phone|edge_speech_stream", {
          action: "finish",
          text: "",
          language,
          voice,
        }),
      );
      checkedResponse(response, "Edge TTS stream could not be finished.");
      finished = true;
      await waitForNativeSpeech(
        clean,
        mine,
        authorizedSignal,
        "Microsoft Edge",
        estimateEdgeMs(clean),
        options.onFirstAudio,
      );
      doneResolve();
      await authorization;
      cleanup();
    },
    cancel: cancelStream,
    hasDispatched: () => dispatched,
  };
}

/** Local-only one-shot used by emergency voice controls; it never selects a cloud route. */
export async function speakNativeLocal(text: string, language: AppLanguage = "fa"): Promise<void> {
  const speechInput = normalizeForTts(text);
  const segments = prepareTtsSegments(speechInput, language);
  const clean = segments.map((segment) => segment.text).join("");
  if (!clean) return;
  if (!inTauri()) {
    await webSpeechTTS.speak(clean, { language });
    return;
  }
  const mine = ++generation;
  stopCurrent?.();
  cloudSpeechAbort?.abort();
  cloudSpeechAbort = null;
  const nativeLanguage = segments.length === 1 ? segments[0]!.language : language;
  await queueNative(() =>
    mine === generation ? nativeSpeak(clean, { language: nativeLanguage }) : Promise.resolve(),
  );
  if (mine === generation)
    await waitForNativeSpeech(clean, mine, undefined, "local Android", estimateMs(clean));
}

export const webSpeechTTS: TextToSpeech = {
  beginStream(options: SpeechOptions, signal?: AbortSignal): Promise<SpeechTextStream | null> {
    return beginEdgeSpeechStream(options, signal);
  },

  async speak(text: string, options?: SpeechOptions): Promise<void> {
    // Normalize a transient TTS copy. The transcript and conversation history remain raw.
    const language =
      options?.language === "en" ? "en" : options?.language === "fa" ? "fa" : getLanguage();
    const normalized = normalizeForTts(text);
    // Only short known technical runs in a Persian Edge reply are phoneticized; a
    // multiword English phrase remains intact for Emma. This is a transient TTS copy.
    const speechInput =
      options?.engine === "edge" && language === "fa"
        ? normalizeEnglishTechnicalTermsForPersianTts(normalized)
        : normalized;
    const segments = prepareTtsSegments(speechInput, language);
    const clean = segments.map((segment) => segment.text).join("");
    if (!clean) return;
    const hasLatinSegments = segments.some((segment) => segment.language === "en");
    const allEnglish =
      segments.length > 0 && segments.every((segment) => segment.language === "en");
    const englishWordCount = (clean.match(/[A-Za-z]+(?:[-'][A-Za-z]+)*/gu) ?? []).length;
    const edgeVoice =
      allEnglish && (language === "en" || englishWordCount >= 3)
        ? "en-US-EmmaMultilingualNeural"
        : "fa-IR-DilaraNeural";
    const mine = ++generation;
    let completed = false;

    try {
      // Native Android owns focus and playback. Cloud TTS is separately consented; short
      // Persian tech tokens use Dilara and full English phrases use harmonized Emma.
      if (inTauri()) {
        if (stopCurrent) stopCurrent();
        const previousCloud = cloudSpeechAbort;
        if (previousCloud) {
          previousCloud.abort();
          cloudSpeechAbort = null;
          await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
        }
        if (mine !== generation) return;

        if (options?.engine === "edge") {
          const consented = await hasEdgeTtsConsent().catch(() => false);
          if (mine !== generation) return;
          if (consented) {
            try {
              // Keep each short response in one Edge job, one WebSocket session and one
              // PCM player. Full English phrases use Emma; mixed phrases are SSML-routed.
              await speakWithEdge(
                clean,
                {
                  ...options,
                  language: edgeVoice === "en-US-EmmaMultilingualNeural" ? "en" : "fa",
                  voice: edgeVoice,
                },
                mine,
              );
              completed = true;
              return;
            } catch (error) {
              if (
                mine !== generation ||
                (error instanceof DOMException && error.name === "AbortError")
              )
                return;
              // An Edge failure must not restart the report through Android System TTS.
              throw error;
            }
          }
          // Without separate Edge consent, retain the existing on-device route.
        }

        if (options?.engine === "gemini" && options.apiKey?.trim() && !hasLatinSegments) {
          const consented = await hasGeminiTtsConsent();
          if (mine !== generation) return;
          if (consented) {
            await speakWithGemini(clean, options, mine);
            completed = true;
            return;
          }
        }

        const nativeLanguage = segments.length === 1 ? segments[0]!.language : language;
        await queueNative(() =>
          mine === generation
            ? nativeSpeak(clean, { language: nativeLanguage })
            : Promise.resolve(),
        );
        if (mine !== generation) return;
        await waitForNativeSpeech(
          clean,
          mine,
          undefined,
          "Android",
          estimateMs(clean),
          options?.onFirstAudio,
        );
        completed = true;
        return;
      }

      // Browser preview remains script-aware; only the Edge neural request is unified.
      const s = synth();
      if (!s) {
        completed = true;
        return;
      }
      const browserGeneration = mine;
      await new Promise<void>((resolve) => {
        let index = 0;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (stopCurrent === cancel) stopCurrent = null;
          resolve();
        };
        const timer = setTimeout(
          () => {
            s.cancel();
            finish();
          },
          Math.min(45_000, 2_500 + clean.length * 70),
        );
        const cancel = () => {
          s.cancel();
          finish();
        };
        stopCurrent = cancel;
        const speakNext = () => {
          if (done) return;
          if (browserGeneration !== generation || index >= segments.length) {
            finish();
            return;
          }
          try {
            const part = segments[index++];
            const utterance = new SpeechSynthesisUtterance(part.text);
            utterance.lang = speechLanguageTag(part.language);
            const voice = pickVoice(s, part.language);
            if (voice) utterance.voice = voice;
            utterance.rate = part.language === "fa" ? 0.97 : 1.0;
            utterance.pitch = part.language === "fa" ? 1.02 : 1.0;
            utterance.onend = speakNext;
            utterance.onerror = speakNext;
            s.speak(utterance);
          } catch {
            speakNext();
          }
        };
        try {
          s.cancel();
          speakNext();
        } catch {
          finish();
        }
      });
      completed = true;
    } finally {
      // Fail closed: every failed current dispatch cancels any outstanding cloud/player
      // work. Native STOP owns the Android finalizer; generation guards protect replacements.
      if (!completed && mine === generation) {
        cloudSpeechAbort?.abort();
        cloudSpeechAbort = null;
        if (stopCurrent) {
          stopCurrent();
          stopCurrent = null;
        }
        if (inTauri()) {
          await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
        } else {
          try {
            synth()?.cancel();
          } catch {
            /* best-effort browser cleanup */
          }
        }
      }
    }
  },

  stop(): Promise<void> {
    generation++;
    cloudSpeechAbort?.abort();
    cloudSpeechAbort = null;
    if (inTauri()) void queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
    if (stopCurrent) stopCurrent(); // cut the native "speaking" wait short
    try {
      synth()?.cancel();
    } catch {
      /* ignore */
    }
    return Promise.resolve();
  },
};
