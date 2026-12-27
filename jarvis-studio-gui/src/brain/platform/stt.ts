/* Speech-to-text — ANDROID FORK.
 *
 * Captures microphone audio in the WebView via MediaRecorder, then transcribes it
 * with Groq Whisper Large v3 or Google Cloud Speech-to-Text v2. Cloud STT requires
 * configured credentials, network access and any applicable quota or billing.
 */

import { platformFetch, singleAttemptFetch, withRetry } from "../tools/httpClient";
import { transcribeNativeAudio } from "./nativeSpeech";
import { markLatency } from "./latencyTrace";
import { hasCloudAudioConsent } from "./cloudAudioConsent";
import { requireUsableWhisperAudio } from "./whisperAudioQuality";
import { bytesToBase64 } from "../tools/base64";
import {
  requireCloudAudioConsent,
  requireCloudAudioReady,
  withCloudAudioAuthorization,
  withCloudAudioRequest,
} from "./cloudAudioConsent";
import { splitKeys } from "../resolveConfig";
import {
  DEFAULT_LANGUAGE,
  speechLanguageTag,
  whisperLanguageCode,
  type AppLanguage,
} from "../language";

const GROQ_STT_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
// Preserve the existing full-v3 selection. Persian quality, latency and actual
// account cost require separate measurement; vendor-wide figures do not establish them.
const WHISPER_MODEL = "whisper-large-v3";
// Biases spelling/vocabulary toward assistant commands. Whisper can echo its prompt
// on near-silence, so isNoiseTranscript() screens an exact echo.
const WHISPER_PROMPT = "Hey Jarvis, a voice command for a phone assistant.";
// Persian is explicitly selected in the multipart request. Do not bias free /
// colloquial speech toward an invented assistant-command template on weak audio.
const WHISPER_PROMPT_FA = "";

/** The first recording container the WebView supports (Whisper accepts all). */
function pickRecordMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  for (const m of [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/3gpp",
  ]) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

const TICK_MS = 100;
// Conservative endpoint debounce: 4.5 seconds of quiet after speech. This avoids
// clipping sentence-final words and normal pauses on Android/WebView microphones.
const SILENT_TICKS = 45;
const NO_SPEECH_TICKS = 80; // 8 s with nothing that stands out

/** How a recording ended. */
export interface SpeechEnd {
  /** Something stood out from the room. False: it ended with nothing said. */
  heard: boolean;
  /** The quiet it waited for (the per-request timings): 700 ms, or
   *  the no-speech limit. */
  silenceMs: number;
}

/**
 * Has the speaker finished? null while they may still be talking. `levels` is the RMS of
 * each tick since the mic opened. The room level is re-judged over the whole recording
 * every time, so a command that starts the instant the mic opens still counts once the
 * room behind it has been heard. `noSpeechTicks`: how long to wait when nothing is said.
 * ponytail: plain energy VAD (the wake engine has its own, WakePreRoll.kt) — swap for a
 * model VAD (Silero) if loud rooms keep it from ending; tapping the mic always works.
 */
export function speechEnd(levels: number[], noSpeechTicks = NO_SPEECH_TICKS): SpeechEnd | null {
  const live = levels.filter((v) => v > 0); // exact zeros: mic or analyser still opening
  if (live.length < Math.min(10, noSpeechTicks)) return null;
  const room = [...live].sort((a, b) => a - b)[Math.floor(live.length / 10)];
  // A fixed 0.01 RMS floor drops quiet syllables on handset microphones. Keep
  // detection relative to the measured room, with a lower safety floor instead.
  const loud = Math.max(0.005, room * 2);
  let last = -1; // the last tick of the last run of 2+ loud ones (a lone one is a blip)
  let run = 0;
  levels.forEach((level, i) => {
    // Two consecutive ticks above the adaptive room threshold qualify speech; avoid
    // a rise-over-history gate that rejects a speaker who starts loudly at mic-open.
    run = level > loud ? run + 1 : 0;
    if (run >= 2) last = i;
  });
  if (last < 0) {
    return live.length >= noSpeechTicks
      ? { heard: false, silenceMs: noSpeechTicks * TICK_MS }
      : null;
  }
  // Do not finalize on the first loud tick of resumed speech while waiting
  // for its second confirming tick (especially after a 600 ms breath).
  if (run > 0) return null;
  const silent = SILENT_TICKS;
  const minimumInputTicks = 60; // 6000 ms minimum captured duration
  return levels.length - 1 - last >= silent && levels.length >= minimumInputTicks
    ? { heard: true, silenceMs: silent * TICK_MS }
    : null;
}

/** Records a single push-to-talk turn from the microphone. */
export class MicRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private heardSpeech = false;

  private pendingStop: ((blob: Blob | null) => void) | null = null;

  get recording(): boolean {
    return this.recorder?.state === "recording";
  }

  /** Begin capturing. Throws if mic permission is denied / unavailable. */
  async start(
    options: {
      voiceProcessing?: boolean;
      onPreview?: (blob: Blob) => void;
      onFirstVoice?: () => void;
      onInterrupted?: () => void;
      shouldContinue?: () => boolean;
    } = {},
  ): Promise<void> {
    if (this.recording) return;
    if (this.pendingStop) throw new Error("Previous microphone capture is still closing.");
    // Preferences only: hardware/WebView may ignore them; this is not proof of AEC.
    const audio = options.voiceProcessing
      ? {
          echoCancellation: { ideal: true },
          noiseSuppression: { ideal: true },
          autoGainControl: { ideal: true },
        }
      : true;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    markLatency("mic_open");
    try {
      // getUserMedia cannot be cancelled while its prompt is pending. Do not start
      // MediaRecorder if consent or the user's request changed while awaiting it.
      if (options.shouldContinue && !options.shouldContinue())
        throw new DOMException("Cancelled", "AbortError");
      this.stream
        .getTracks()
        .forEach((track) =>
          track.addEventListener?.("ended", () => options.onInterrupted?.(), { once: true }),
        );
      this.chunks = [];
      this.heardSpeech = false;
      let previewCount = 0;
      let lastPreviewAt = performance.now();
      const mime = pickRecordMime();
      this.recorder = mime
        ? new MediaRecorder(this.stream, { mimeType: mime })
        : new MediaRecorder(this.stream);
      const recording = this.recorder;
      recording.onerror = () => {
        if (this.recorder !== recording) return;
        this.cleanup();
        options.onInterrupted?.();
      };
      this.recorder.ondataavailable = (e) => {
        if (this.recorder !== recording) return; // ignore late events from an old capture
        if (e.data && e.data.size > 0) this.chunks.push(e.data);
        // Groq Whisper is an HTTP file API, not a streaming recognizer. Bounded,
        // cumulative snapshots retain the WebM header. Final STT is authoritative.
        const now = performance.now();
        if (
          options.onPreview &&
          this.heardSpeech &&
          previewCount < 3 &&
          now - lastPreviewAt >= 2_000
        ) {
          previewCount++;
          lastPreviewAt = now;
          options.onPreview(
            new Blob(this.chunks, { type: this.recorder?.mimeType || mime || "audio/webm" }),
          );
        }
      };
      this.recorder.start(250);
    } catch (error) {
      // Revoke the acquired microphone even if constructing/starting MediaRecorder fails.
      this.cleanup();
      throw error;
    }
  }

  /** Calls `done` once, when the speaker has finished (or `noSpeechMs` passed with nothing
   *  said). Ends with the recording. Without Web Audio it never calls, and the recording
   *  runs until it's stopped by hand. */
  onSpeechEnd(done: (end: SpeechEnd) => void, noSpeechMs = NO_SPEECH_TICKS * TICK_MS): void {
    const recorder = this.recorder;
    if (!recorder || !this.stream || typeof AudioContext === "undefined") return;
    const ctx = new AudioContext();
    void ctx.resume().catch(() => {});
    const analyser = ctx.createAnalyser();
    // Each tick reads the newest fftSize samples: 4096 is ~85 ms of the 100 ms at 48 kHz.
    // 2048 (~43 ms) skipped over half of every tick, so soft speech read as silence
    // (2026-12-04 audit).
    analyser.fftSize = 4096;
    ctx.createMediaStreamSource(this.stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const levels: number[] = [];
    const noSpeechTicks = Math.round(noSpeechMs / TICK_MS);
    const timer = setInterval(() => {
      const over = this.recorder !== recorder || !this.recording;
      let end: SpeechEnd | null = null;
      if (!over) {
        analyser.getFloatTimeDomainData(samples);
        levels.push(Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length));
        // Two consecutive speech-energy ticks gate previews: never upload idle audio.
        const tail = levels.slice(-2);
        const floor = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 10)] || 0;
        if (!this.heardSpeech && tail.length === 2 && tail.every((v) => v > Math.max(0.005, floor * 2))) {
          this.heardSpeech = true;
          markLatency("vad_first_voice");
        }
        end = speechEnd(levels, noSpeechTicks);
        if (!end) return;
      }
      clearInterval(timer);
      void ctx.close().catch(() => {});
      if (end) {
        markLatency("vad_endpoint");
        done(end);
      }
    }, TICK_MS);
  }

  /** Stop and return the recorded audio (or null if nothing captured). */
  stop(): Promise<Blob | null> {
    if (this.pendingStop) return Promise.resolve(null);
    return new Promise((resolve) => {
      const mr = this.recorder;
      if (!mr || mr.state === "inactive") {
        this.cleanup();
        markLatency("stop_complete");
        resolve(null);
        return;
      }
      let completed = false;
      const finish = (blob: Blob | null) => {
        if (completed) return;
        completed = true;
        clearTimeout(timer);
        this.pendingStop = null;
        if (this.recorder === mr) this.cleanup();
        markLatency("stop_complete");
        resolve(blob);
      };
      // Normally onstop arrives immediately with the final dataavailable chunk.
      // A broken WebView must not leave a voice turn or microphone pending forever.
      const timer = setTimeout(() => finish(null), 1_000);
      this.pendingStop = finish;
      mr.onstop = () => {
        const type = mr.mimeType || "audio/webm";
        finish(this.chunks.length ? new Blob(this.chunks, { type }) : null);
      };
      mr.onerror = () => finish(null);
      try { mr.stop(); } catch { finish(null); }
    });
  }

  release(): void { this.cancel(); }

  cancel(): void {
    this.pendingStop?.(null);
    try {
      this.recorder?.stop();
    } catch {
      /* ignore */
    }
    this.cleanup();
  }

  private cleanup(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      this.recorder.onerror = null;
    }
    this.recorder = null;
    this.chunks = [];
  }
}

/** Transcribe a recorded audio blob to text via Groq Whisper Large v3. `prompt: ""`
 *  sends none — the wake check needs Whisper unbiased toward writing "Hey Jarvis". */
export class GroqSttTransportError extends Error {
  constructor(message: string, public readonly fallbackEligible: boolean) { super(message); }
}

export async function transcribeWithGroq(
  blob: Blob,
  groqKey: string,
  prompt: string | undefined,
  language: AppLanguage = DEFAULT_LANGUAGE,
  signal?: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  const connectionMessage = "ارور ۴۰۳: لطفاً اتصال فیلترشکن به سرور Groq را بررسی کنید";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let form: FormData | null = null;
  let settled = false;
  let rejectCancellation: (error: Error) => void = () => {};
  const cancellation = new Promise<never>((_, reject) => { rejectCancellation = reject; });
  const cancel = () => {
    controller.abort();
    rejectCancellation(new DOMException("Cancelled", "AbortError"));
  };
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject the deadline first so transports reporting AbortError do not hide it.
      reject(new GroqSttTransportError("مهلت ۱۵ ثانیه‌ای ارسال صوت به Groq تمام شد؛ اتصال فیلترشکن را بررسی کنید.", true));
      controller.abort();
    }, 15_000);
  });
  const work = withCloudAudioAuthorization("groq", controller.signal, async (uploadSignal) => {
    if (settled || uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
    await requireUsableWhisperAudio(blob, uploadSignal);
    const type = blob.type || "";
    const ext = type.includes("wav") ? "wav" : type.includes("mp4") ? "m4a" : "webm";
    form = new FormData();
    form.append("file", blob, `speech.${ext}`);
    form.append("model", WHISPER_MODEL);
    form.append("response_format", "json");
    form.append("language", whisperLanguageCode(language));
    form.append("temperature", "0");
    if (prompt) form.append("prompt", prompt);
    await requireCloudAudioConsent("groq");
    if (settled || uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
    let res: Response;
    try {
      res = await singleAttemptFetch(GROQ_STT_URL, {
        method: "POST",
        // Let FormData generate multipart/form-data INCLUDING its boundary.
        // Native HTTP can set UA; browser transport removes this forbidden header.
        headers: { Authorization: `Bearer ${groqKey}`, Accept: "application/json", "User-Agent": "NEX/3.1 (Android; Groq STT)" },
        body: form,
        signal: uploadSignal,
      });
    } catch {
      if (uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
      throw new GroqSttTransportError(connectionMessage, true);
    }
    if (!res.ok) {
      // Do not wait for a Cloudflare HTML body or retry a rejected upload.
      void res.body?.cancel().catch(() => {});
      throw new GroqSttTransportError(res.status === 403 ? connectionMessage : `خطای تبدیل صوت Groq: HTTP ${res.status}`, res.status === 403);
    }
    const json = (await res.json().catch((error: unknown) => {
      if (uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
      throw new Error(connectionMessage, { cause: error });
    })) as { text?: string } | null;
    if (settled || uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
    return typeof json?.text === "string" ? json.text.trim() : "";
  });
  try {
    // Includes authorization, upload and body parsing; even an uncooperative
    // transport cannot keep the UI pending past the four-second deadline.
    return await Promise.race([work, deadline, cancellation]);
  } finally {
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
    (form as FormData | null)?.delete("file");
    form = null;
  }
}

/** Transcribe via Google Cloud Speech-to-Text v2 (Chirp model) using Vertex AI credentials. */
export async function transcribeWithVertex(
  blob: Blob,
  saJson: string,
  region = "us-central1",
  language: AppLanguage = DEFAULT_LANGUAGE,
  signal?: AbortSignal,
): Promise<string> {
  return withCloudAudioAuthorization("google", signal, async (uploadSignal) => {
    // Import dynamically to avoid circular deps at module load time
    const { getAccessToken, extractProjectId } = await import("../providers/vertexAuth");
    const project = extractProjectId(saJson);
    const token = await getAccessToken(saJson);
    if (uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");

    // Convert blob to base64
    const buf = await blob.arrayBuffer();
    const audioBase64 = bytesToBase64(new Uint8Array(buf));

    const body = JSON.stringify({
      config: {
        autoDecodingConfig: {},
        model: "chirp_2",
        languageCodes: [speechLanguageTag(language)],
        features: { enableAutomaticPunctuation: true },
      },
      content: audioBase64,
    });

    // Speech-to-Text v2 requires a recognizer resource. `_` is Google's implicit
    // recognizer, so no separately provisioned recognizer is needed.
    const url = `https://${region}-speech.googleapis.com/v2/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(region)}/recognizers/_:recognize`;

    const res = await withRetry(
      async () => {
        await requireCloudAudioConsent("google");
        if (uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
        return platformFetch()(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body,
          signal: uploadSignal,
        });
      },
      1200,
      uploadSignal,
    );

    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Cloud STT ${res.status}: ${detail.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      results?: Array<{ alternatives?: Array<{ transcript?: string }> }>;
    } | null;
    const results = json?.results ?? [];
    const transcript = results
      .map((r) => r?.alternatives?.[0]?.transcript ?? "")
      .join(" ")
      .trim();
    return transcript;
  });
}

/** Transcribe only with the explicitly selected and authorized provider. */
export async function transcribe(
  blob: Blob,
  keys: {
    groqKey?: string;
    vertexSaJson?: string;
    prompt?: string;
    language?: AppLanguage;
    signal?: AbortSignal;
    allowNativeFallback?: boolean;
  },
): Promise<string> {
  // The Groq field may hold several keys, one per line; the whole string in the
  // Bearer header broke voice for anyone who pasted more than one.
  const [groqKey] = splitKeys(keys.groqKey);
  const saJson = (keys.vertexSaJson || "").trim();
  const language = keys.language ?? DEFAULT_LANGUAGE;
  // The wake check sends `prompt: ""` (an unbiased ear); everything else gets the
  // language's own vocabulary nudge.
  const prompt = keys.prompt ?? (language === "en" ? WHISPER_PROMPT : WHISPER_PROMPT_FA);
  return withCloudAudioRequest(keys.signal, async (requestSignal) => {
    const provider = await requireCloudAudioReady(keys);
    if (requestSignal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (provider === "android") return transcribeNativeAudio(blob, language, requestSignal);
    if (provider === "groq") {
      try { return await transcribeWithGroq(blob, groqKey, prompt, language, requestSignal); }
      catch (error) {
        if (requestSignal.aborted) throw new DOMException("Cancelled", "AbortError");
        if (keys.allowNativeFallback === false || !(error instanceof GroqSttTransportError) || !error.fallbackEligible || !(await hasCloudAudioConsent("android"))) throw error;
        return transcribeNativeAudio(blob, language, requestSignal);
      }
    }
    return transcribeWithVertex(blob, saJson, "us-central1", language, requestSignal);
  });
}

/** Conservative Persian character unification: preserve ZWNJ, digits, English and punctuation. */
export function normalizePersianTranscript(text: string): string {
  return text.replace(/ي/g, "ی").replace(/ك/g, "ک").trim();
}

const FAST_EXIT_COMMANDS = new Set([
  "خاموش شو", "بسته شو", "برو بخواب", "بخواب", "دیگه باهات کاری ندارم", "کاری ندارم",
  "میکروفن رو خاموش کن", "میکروفون رو خاموش کن", "فعلا بای", "بای بای",
  "خداحافظ", "خدافظ", "فعلا کافیه", "تمومه", "ساکت شو", "خروج",
]);

/** Exact whole-utterance local shutdown command; never forward these to the model. */
export function isFastExitCommand(text: string): boolean {
  const normalized = normalizePersianTranscript(text)
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/‌/g, " ")
    .replace(/[.!؟?،؛,:]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^فعلاً/u, "فعلا");
  return FAST_EXIT_COMMANDS.has(normalized);
}

/**
 * Whisper (and Chirp) reliably "hallucinate" a short stock phrase when handed near-
 * silence or unintelligible noise — most often "Thank you." / "Thanks for watching!" /
 * "you" / "Bye." — because those dominate its training data's trailing frames. After
 * the wake word, an empty command window would otherwise fire one of these as a real
 * command (NEX replying to a phantom "thank you"). This screens them out. Kept to
 * whole-utterance matches so it never eats a genuine short command like "call mom".
 */
const HALLUCINATION_PHRASES = new Set([
  "thank you",
  "thank you.",
  "thanks",
  "thanks.",
  "thank you very much",
  "thanks for watching",
  "thanks for watching!",
  "thank you for watching",
  "thank you for watching.",
  "please subscribe",
  "you",
  "bye",
  "bye.",
  "bye bye",
  "goodbye",
  "so",
  "okay",
  "ok",
  "the",
  "i'm sorry",
  "silence",
  "[silence]",
  "[ silence ]",
  "music",
  "[music]",
  "[ music ]",
  "applause",
  "[applause]",
  "you're welcome",
  "see you next time",
  // Persian equivalents, so the same screening protects a fa-IR ear.
  "متشکرم",
  "متشکرم.",
  "خیلی ممنون",
  "ممنون",
  "ممنون.",
  "مرسی",
  "مرسی.",
  "سلام",
  "سلام.",
  "خداحافظ",
  "خداحافظ.",
  "بدرود",
  "لطفا",
  "لطفاً",
  "لطفاً.",
  "خوب",
  "خیلی خوب",
]);

// The Persian vocabulary nudge must be screened exactly like the English one.
const PROMPT_ECHO_FA = /^(یک دستور به فارسی برای دستیار صوتی|دستور صوتی)[.؟!]?$/;

// The wake word may already be stripped, so match the prompt's tail.
const PROMPT_ECHO = /^(hey jarvis )?a voice command for a phone assistant$/;

export function isNoiseTranscript(text: string): boolean {
  const norm = (text || "")
    .toLowerCase()
    // Persian punctuation and ZWNJ count as separators, exactly like English ones.
    .replace(/[.!?…,;:"'”“،؛؟!]/g, "")
    .replace(/\u200c/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return true;
  return HALLUCINATION_PHRASES.has(norm) || PROMPT_ECHO.test(norm) || PROMPT_ECHO_FA.test(norm);
}

/*
 * A spoken request that ends on a joiner — "turn on the torch and", "…, then", "torch on
 * aur", a trailing comma — was cut by a pause in the middle of a chain: the pause ended
 * the recording, not the request (2026-12-04, "chained commands hardly work"). useVoice
 * listens on for the rest instead of running half of it. Kept here beside
 * isNoiseTranscript, not in the Rust core: like it, this screens what the recogniser wrote
 * before anything reaches the brain.
 */
/** What Whisper writes after a line that broke off: "and...", "and.", "and -". */
const BROKEN_OFF = /[\s.…!?\-–—]+$/;
const JOINER = /(?:,|\b(?:and|then|also|plus|aur|phir))$/i;
/** Endings that only look like one: a name ("open Disney Plus", "Apple TV plus": Whisper
 *  capitalises the name before it) and Hinglish "a bit / one more" ("volume thoda aur"). */
const NOT_JOINED = [/\b[A-Z]\S*\s+[Pp]lus$/, /\b(?:thoda|ek|kuch)\s+aur$/i];

/** Does this transcript stop on a joiner, so more was coming? */
export function endsOnJoiner(text: string): boolean {
  const t = (text || "").replace(BROKEN_OFF, "");
  return JOINER.test(t) && !NOT_JOINED.some((re) => re.test(t));
}

/** A chain's first part (it ends on a joiner) and what was said after it, as one request.
 *  With nothing more said, the first part alone, its dangling joiner dropped. */
export function joinChain(first: string, rest: string): string {
  let t = (first || "").replace(BROKEN_OFF, "");
  const more = (rest || "").trim();
  if (more) return `${t} ${more}`;
  while (endsOnJoiner(t)) t = t.replace(JOINER, "").replace(BROKEN_OFF, "");
  return t.trim();
}

/** True when this WebView can capture microphone audio. */
export function micAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function" &&
    typeof window !== "undefined" &&
    "MediaRecorder" in window
  );
}
