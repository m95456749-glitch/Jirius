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
import type { SpeechOptions, TextToSpeech } from "./index";
import { inTauri } from "../tools/httpClient";
import { bytesToBase64 } from "../tools/base64";
import { hasGeminiTtsConsent, withGeminiTtsAuthorization } from "./geminiTtsConsent";
import { hasEdgeTtsConsent, withEdgeTtsAuthorization } from "./edgeTtsConsent";
import { splitTtsText, streamGeminiTtsAudio } from "../tts/geminiTts";
import { stripMarkdownForSpeech } from "../formatting";
import { getLanguage } from "../../i18n";
import { speechLanguageTag, type AppLanguage } from "../language";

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
  const result = await invoke("plugin:phone|speak", payload) as
    { ok?: boolean; summary?: string } | undefined;
  if (result?.ok === false) throw new Error(result.summary || "Android speech request was rejected.");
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
  nativeCommands = result.then(() => {}, () => {});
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
    const st = await invoke("plugin:phone|poll_speaking") as { speaking?: boolean; tts_error?: string };
    return typeof st?.speaking === "boolean" ? { speaking: st.speaking, error: st.tts_error } : null;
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
      tts_language?: string; tts_language_status?: string;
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
function pickVoice(s: SpeechSynthesis, language: AppLanguage = getLanguage()): SpeechSynthesisVoice | null {
  const voices = s.getVoices();
  if (!voices.length) return null;
  const tag = speechLanguageTag(language);
  const prefix = tag.slice(0, 2).toLowerCase();
  const mine = voices.filter((v) => (v.lang || "").toLowerCase().replace("_", "-").startsWith(prefix));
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
      if (error) reject(error); else resolve();
    };
    const stop = () => finish();
    const onAbort = () => {
      if (mine !== generation) {
        finish();
        return;
      }
      // Consent revocation must silence an already-buffered cloud utterance too.
      void queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}))
        .finally(() => finish(new Error(`${provider} TTS was stopped because its separate consent changed.`)));
    };
    // A timeout is not proof that playback completed: stop and report it.
    const safetyTimer = setTimeout(() => {
      void queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
      finish(new Error("Android speech playback timed out."));
    }, timeoutMs);
    const poller = setInterval(() => {
      void pollNativeSpeaking().then((state) => {
        if (settled || !state) return;
        if (state.error) finish(new Error(state.error));
        else if (!state.speaking) finish();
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
    if (mine !== generation || activeSignal.aborted) throw new DOMException("Cancelled", "AbortError");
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
    const response = await queueNative(() => invoke("plugin:phone|write_pcm_speech", {
      audioBase64: bytesToBase64(bytes),
    }));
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
      await waitForNativeSpeech(clean, mine, authorizedSignal);
    });
  } catch (error) {
    if (mine !== generation) return; // STOP/replacement already owns native cleanup.
    if (began) await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
    throw error;
  } finally {
    if (cloudSpeechAbort === controller) cloudSpeechAbort = null;
  }
}

async function speakWithEdge(clean: string, options: SpeechOptions, mine: number): Promise<void> {
  const controller = new AbortController();
  cloudSpeechAbort = controller;
  let began = false;
  let activeSignal: AbortSignal = controller.signal;
  const language = options.language === "en" ? "en" : "fa";
  const assertCurrent = () => {
    if (mine !== generation || activeSignal.aborted) throw new DOMException("Cancelled", "AbortError");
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
        await queueNative(() => nativeSpeak(clean, {
          engine: "edge",
          language,
          voice: options.voice,
        }));
      } finally {
        authorizedSignal.removeEventListener("abort", stopWhileStarting);
      }
      began = true;
      assertCurrent();
      // Keep authorization through playback so consent revocation silences buffered PCM too.
      await waitForNativeSpeech(clean, mine, authorizedSignal, "Microsoft Edge", estimateEdgeMs(clean));
    });
  } catch (error) {
    if (mine !== generation) return;
    if (began && !activeSignal.aborted)
      await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
    throw error;
  } finally {
    if (cloudSpeechAbort === controller) cloudSpeechAbort = null;
  }
}

export const webSpeechTTS: TextToSpeech = {
  async speak(text: string, options?: SpeechOptions): Promise<void> {
    // The transcript can contain **bold** and other readable Markdown. Passing
    // it through unchanged makes Android literally say "asterisk asterisk".
    const clean = stripMarkdownForSpeech(text);
    if (!clean) return;

    // Native Android owns focus and playback. Cloud TTS is used only when explicitly
    // selected and its separate secure consent is readable and granted; otherwise replies
    // stay on-device. Gemini additionally requires the user's Gemini API key.
    if (inTauri()) {
      const mine = ++generation;
      if (stopCurrent) stopCurrent();
      const previousCloud = cloudSpeechAbort;
      if (previousCloud) {
        previousCloud.abort();
        cloudSpeechAbort = null;
        await queueNative(() => invoke("plugin:phone|stop_speaking").catch(() => {}));
      }
      if (mine !== generation) return;

      if (options?.engine === "edge") {
        const consented = await hasEdgeTtsConsent();
        if (mine !== generation) return;
        if (consented) {
          await speakWithEdge(clean, options, mine);
          return;
        }
      }

      if (options?.engine === "gemini" && options.apiKey?.trim()) {
        const consented = await hasGeminiTtsConsent();
        if (mine !== generation) return;
        if (consented) {
          await speakWithGemini(clean, options, mine);
          return;
        }
      }

      const language = options?.language === "en" ? "en" : options?.language === "fa" ? "fa" : getLanguage();
      await queueNative(() => mine === generation
        ? nativeSpeak(clean, { language })
        : Promise.resolve());
      if (mine !== generation) return;
      await waitForNativeSpeech(clean, mine);
      return;
    }

    // Browser-preview path: the Web Speech synthesis API (works in real browsers).
    const s = synth();
    if (!s) return;
    await new Promise<void>((resolve) => {
      try {
        s.cancel(); // never overlap with a previous utterance
        const u = new SpeechSynthesisUtterance(clean);
        const v = pickVoice(s, getLanguage());
        if (v) u.voice = v;
        u.rate = 1.0;
        u.pitch = 1.0;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        u.onend = finish;
        u.onerror = finish;
        // Safety net: if onend never fires (some WebViews/headless), resolve anyway.
        const timer = setTimeout(finish, Math.min(45000, 2500 + clean.length * 70));
        s.speak(u);
      } catch {
        resolve();
      }
    });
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
