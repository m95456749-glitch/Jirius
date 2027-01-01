/* Wake word ("Hey Nex") — ANDROID FORK.
 *
 * The constrained Persian Nex decoder listens on-device. On a detection the
 * native engine keeps recording until the command ends and hands over ONE clip — the
 * seconds before the wake plus the command (CommandCapture in WakePreRoll.kt). It is
 * transcribed once; the command counts only if the recogniser also heard "Hey Nex" in
 * it, and is whatever follows that. The mic is never handed over, so "Hey Nex, open X"
 * in one breath keeps its first words (the old WebView-mic handoff lost ~0.5–1 s).
 *
 * The old Whisper-in-a-loop hack (record 3.5s → API → regex → repeat) is gone.
 */

import { addPluginListener, invoke } from "@tauri-apps/api/core";
import { transcribe, isNoiseTranscript } from "./stt";
import { inTauri } from "../tools/httpClient";
import { base64ToBytes } from "../tools/base64";
import { ingestNativeVoiceDiagnostic, recordVoiceDiagnostic } from "./voiceDiagnostics";
import { currentLatencyTurn } from "./latencyTrace";
import { countWordLoss } from "./wordLossCounters";

/** Nex addresses accepted by the native Persian spotter as well as cloud STT.
 * Word boundaries must be Unicode-aware: JS \b alone also matches inside Persian. */
const WAKE_PHRASE_NEX =
  /(?<![\p{L}\p{N}_])(?:(?:سلام|هی|های|hey)[\s\u200C]+)?(?:نکس|نیکس|nex|neks)(?:[\s\u200C]+(?:بیدار)[\s\u200C]+شو)?(?![\p{L}\p{N}_])/iu;

/** End offset of the LAST wake phrase in `text`, or -1. */
function lastWakeEnd(text: string): number {
  let end = -1;
  for (const re of [WAKE_PHRASE_NEX]) {
    for (const m of text.matchAll(new RegExp(re.source, "giu"))) {
      const e = (m.index ?? 0) + m[0].length;
      if (e > end) end = e;
    }
  }
  return end;
}

export function heardWakePhrase(text: string): boolean {
  return lastWakeEnd(text) >= 0;
}

// How long to wait for the clip: the native capture's 15 s ceiling plus slack.
const CLIP_WAIT_MS = 19000;
const POLL_MS = 350; // Keep native bridge polling below three requests per second.
// Polling exists only while the wake listener is active; non-wake idle UI is stopped.
const POLL_MS_HOT: Record<string, number> = { normal: POLL_MS, moderate: 500, severe: 700, emergency: 1000 };
export function pollDelayMsFor(tier: string | undefined): number {
  return POLL_MS_HOT[tier ?? "normal"] ?? POLL_MS;
}
const POLL_STUCK_MS = 3000; // a poll unanswered this long is presumed dropped
const START_RETRY_BASE_MS = 500;
const START_RETRY_MAX_MS = 8000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Diagnostic-only HUD toast bridge. Never throws into audio handling. */
export const DEBUG_WAKE_TOASTS = true;
export function emitWakeDiagnosticToast(text: string): void {
  if (!DEBUG_WAKE_TOASTS) return;
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("nex:wake-diagnostic-toast", { detail: { text } }));
    }
  } catch {
    // Diagnostics must never affect wake/audio processing.
  }
}

export const DEFAULT_WAKE_SENSITIVITY = 60;

export function normalizeWakeSensitivity(level: unknown): number {
  return typeof level === "number" && Number.isFinite(level)
    ? Math.max(0, Math.min(100, Math.round(level)))
    : DEFAULT_WAKE_SENSITIVITY;
}

/** Native preferences apply to the running listener and survive service/app restarts. */
export async function setWakeSensitivity(level: number): Promise<void> {
  if (!inTauri()) return;
  const response = await invoke<{ ok: boolean; summary: string }>(
    "plugin:phone|set_wake_sensitivity",
    { level: normalizeWakeSensitivity(level) },
  );
  if (response?.ok !== true) {
    throw new Error(response?.summary || "Could not save wake word sensitivity.");
  }
}

function stripWake(text: string): string {
  return text
    .replace(new RegExp(WAKE_PHRASE_NEX.source, "giu"), "")
    .replace(/^[\s,.:;!?\-،؛؟…]+/, "")
    .trim();
}

/** The command in a clip's transcript: what follows its LAST wake phrase (the pre-roll
 *  can hold talk from before it). null when no wake phrase was heard — a false wake. */
export function commandAfterWake(text: string): string | null {
  const end = lastWakeEnd(text);
  return end < 0 ? null : stripWake(text.slice(end)).replace(/^جانم[؟?!،,.\s]*/u, "");
}

/** Native acoustic detection gates this clip; allow ASR to omit the wake phrase only then. */
export function commandFromWakeTranscript(text: string, allowMissingWakePhrase = false): string | null {
  const extracted = commandAfterWake(text);
  if (extracted !== null) return extracted.trim() || null;
  if (!allowMissingWakePhrase) return null;
  return text.trim() || null;
}

/** The service-owned Android recognizer started natively right after «جانم».
 *  `seq` is the wake it belongs to; absent when native STT was not eligible. */
export interface NativeSpeechState {
  seq?: number;
  ok?: boolean;
  done?: boolean;
  text?: string;
  partial?: string;
  error?: string;
  listening?: boolean;
}

export interface WakeWordOpts {
  onNativeWake?: (native?: NativeSpeechState) => Promise<boolean | void>;
  groqKey?: string;
  vertexSaJson?: string; // not used to transcribe (that's in `transcribe`) — only to
  // compute the config signature so syncWakeWord() knows when to restart the engine.
  /** `prompt: ""` asks for no vocabulary prompt (the wake check needs an unbiased ear). */
  transcribe?: (blob: Blob, o?: { prompt?: string; signal?: AbortSignal }) => Promise<string>;
  isBusy: () => boolean;
  /** A wake heard while isBusy(): true once NEX is free to take it (a reply being read
   *  out was cut short), false to drop it, having told the user why. Never queues. */
  onBusy?: () => Promise<boolean>;
  onStatus?: (s: "listening" | "thinking" | "idle") => void;
  /** The command, and when it was heard: the clip arrived (the native capture heard it
   *  end) and its transcript came back. For the turn timings, and it marks the request as
   *  said aloud. */
  onCommand: (text: string, heard: { heardAt: number; transcribedAt: number }) => void | boolean | Promise<void | boolean>;
  /** True while command delivery transferred microphone ownership to conversation/TTS. */
  deferRearm?: () => boolean;
  onError?: (msg: string) => void;
  onFatal?: (msg: string) => void;
}

// ── Stuck-listener recovery ───────────────────────────────────────────────────
// Reported live: "after a timer is set, NEX stopped responding to Hey Nex."
// The obvious mechanism — the Clock intent stealing foreground and the mic
// foreground-service resume being refused — was MEASURED AND RULED OUT:
// EXTRA_SKIP_UI keeps NEX as topResumedActivity and polling never pauses.
// The real trigger is still unidentified.
//
// What IS certain from the code is that this listener had two ways to wedge
// permanently, both of which present exactly as "the wake word just stopped":
//   1. `handling` was set before an unbounded await (then getUserMedia; the mic is
//      no longer handed over, but a dropped poll reply would do the same): the
//      finally never runs, `handling` stays true and poll() early-returns forever.
//   2. a failed resume was swallowed by an empty catch, so nothing recovered and
//      nothing was reported.
// So rather than guess at the trigger, bound every wait and supervise the state:
// whatever wedges it, it un-wedges itself within HANDLING_MAX_MS and says so.
const HANDLING_MAX_MS = 45000; // ceiling on one wake→command→resume cycle

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** A detection's clip: base64 WAV of the wake plus the command, and whether anything past
 *  the wake word sounded like speech. */
interface Clip {
  wav: string;
  speech: boolean;
  /** True only when the native AudioRecord handoff supplied the clip. */
  nativeHandoff?: boolean;
  /** Native wake sequence, used for diagnostics only. */
  seq?: number;
}

export class WakeWordListener {
  private on = false;
  private handling = false;
  private transcriptAbort: AbortController | null = null;
  private handlingSince = 0;
  /** The transcript controller of the command currently awaiting onCommand (assistant/TTS time). */
  private deliveringAbort: AbortController | null = null;
  private bootTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setTimeout>;
  /** Last thermal tier seen from the native monitor (mirrors ThermalGuard's ResourcePolicy). */
  private thermalTier = "normal";
  private nextThermalProbeAt = 0;
  private lastSeq = -1; // baseline set on first poll so we ignore prior detections
  private notListeningStreak = 0;
  private onVisible?: () => void;
  /** When the in-flight poll started (0 = none). See poll(). */
  private pollingSince = 0;
  /** One native start at a time; transient failures back off instead of flooding IPC. */
  private startAttempt: Promise<boolean> | null = null;
  private startAttemptResetsUserStop = false;
  private startRetryAt = 0;
  private startRetryDelay = START_RETRY_BASE_MS;
  private lastStartError = "";
  /** A pending native detection can predate this WebView's first baseline poll. */
  private pendingHandledSeq = -1;
  /** Best-effort "janam finished" event subscription (see attachWakeEntryListener). */
  private wakeEntryUnlisten: { unregister(): Promise<void> } | null = null;
  private wakeEntryAttaching = false;
  private diagnosticsUnlisten: { unregister(): Promise<void> } | null = null;
  /** A wake-entry signal arrived mid-poll: poll once more as soon as the reply lands. */
  private wakeEntryQueued = false;
  private readonly clipWaitDiagnostics = new Map<number, ReturnType<typeof setTimeout>>();
  private firstPollDiagnostic = false;
  private readonly traceStartedAt = new Map<number, number>();
  private readonly nativePollAcks = new Set<string>();
  private pollAttemptId = 0;
  private controlAckSent = false;
  private lastClipPollState = "";

  private trace(stage: string, traceId: number | "boot", detail = ""): void {
    try {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const key = traceId === "boot" ? -1 : traceId;
      const start = this.traceStartedAt.get(key) ?? now;
      if (!this.traceStartedAt.has(key)) this.traceStartedAt.set(key, start);
      console.info(`[WAKE_TRACE] stage=${stage} trace=${traceId} atMs=${Math.round(now)} elapsedMs=${Math.round(now - start)} ${detail}`.trim());
    } catch { /* diagnostics cannot affect capture or command delivery */ }
  }

  constructor(private opts: WakeWordOpts) {}

  get active(): boolean {
    return this.on;
  }

  private nativeAck(trace: number | "boot", stage: string, detail = ""): void {
    if (!inTauri()) return;
    try {
      void invoke("plugin:phone|wake_debug_trace", {
        trace: String(trace), stage, detail: detail.slice(0, 64),
      }).catch(() => {});
    } catch { /* best effort only; must never affect the wake path */ }
  }

  start(): void {
    // Android/Tauri is a bridge controller only: WakeWordService owns the sole
    // microphone and this class only invokes/polls PhonePlugin. Never create a JS mic.
    if (this.on || !inTauri()) return;
    this.on = true;
    this.trace("START", "boot");
    this.nativeAck("boot", "JS_LISTENER_START");
    emitWakeDiagnosticToast("[WAKE PROBE] WakeWordListener.start()");
    this.firstPollDiagnostic = false;
    // Defer the native work briefly. The syncWakeWord() singleton already guarantees
    // one instance across re-renders; this second guard covers the remaining case of
    // a rapid CONFIG change (e.g. a key being edited) that stops this listener and
    // starts a new one within a few hundred ms — the delay lets stop() cancel this
    // boot before it issues native invokes.
    this.bootTimer = setTimeout(() => {
      this.bootTimer = undefined;
      if (this.on) this.boot();
    }, 150);
  }

  stop(): void {
    this.on = false;
    this.transcriptAbort?.abort();
    this.handling = false;
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = undefined;
    }
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.wakeEntryQueued = false;
    for (const timer of this.clipWaitDiagnostics.values()) clearTimeout(timer);
    this.clipWaitDiagnostics.clear();
    if (this.wakeEntryUnlisten) {
      void this.wakeEntryUnlisten.unregister().catch(() => {});
      this.wakeEntryUnlisten = null;
    }
    if (this.diagnosticsUnlisten) {
      void this.diagnosticsUnlisten.unregister().catch(() => {});
      this.diagnosticsUnlisten = null;
    }
    if (this.onVisible && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisible);
      this.onVisible = undefined;
    }
    this.opts.onStatus?.("idle");
    void invoke("plugin:phone|stop_wake_word").catch(() => {});
  }

  /**
   * Start the native engine and then POLL it for detections — deliberately NOT the
   * Tauri event/Channel bridge (addPluginListener + trigger). Confirmed live on this
   * device: that bridge drops callbacks during the WebView's startup reloads ("[TAURI]
   * Couldn't find callback id …"), so `register_listener` never completed and native
   * `trigger("wake-detected")` never reached the page — the engine detected "Hey
   * Jarvis" perfectly (score ~0.9) but nothing happened in the app. The plain
   * request/response invoke path, by contrast, is reliable (getDeviceStats polls it
   * every second without loss). So we poll a monotonic detection counter instead.
   */
  private boot(): void {
    // This is an explicit user-enabled start, so it may clear a notification Stop.
    // Automatic recovery below always passes resetUserStop: false.
    void this.requestNativeStart(true);
    this.schedulePoll();
    void this.attachWakeEntryListener();

    // Coming back to the foreground is the moment a resume is most likely to be
    // both needed and permitted (Android refuses a microphone foreground-service
    // start from the background). Cheap insurance for every app-switch path —
    // phone_task, the calendar's ACTION_INSERT fallback, the user leaving the app.
    if (typeof document !== "undefined") {
      this.onVisible = () => {
        if (!this.on || this.handling || document.hidden) return;
        // Returning to NEX is an explicit foreground resume; only this path and the
        // initial user-enabled start may clear a notification Stop.
        void this.poll(); // deliver retained handoff as soon as the page becomes visible
        void this.requestNativeStart(true);
      };
      document.addEventListener("visibilitychange", this.onVisible);
    }
  }

  /**
   * Native fires "wake-entry" on the plugin channel the moment the janam acknowledgement
   * finishes (PhonePlugin.kt -> WakeWordService.onDetected -> announce). That channel can
   * drop during WebView startup reloads (CLAUDE.md rule 4), so it is only an accelerator:
   * the scheduled poll stays the source of truth and every handoff is still delivered
   * through pollOnce() with its seq/pending dedupe. Native STT has already started in
   * PhonePlugin from Kotlin before this observer event; it only lets JS poll the result
   * promptly instead of waiting for a timer Android may throttle while the WebView is hidden.
   */
  private async attachWakeEntryListener(): Promise<void> {
    if (!this.on || this.wakeEntryUnlisten || this.wakeEntryAttaching) return;
    this.wakeEntryAttaching = true;
    try {
      const listener = await addPluginListener("phone", "wake-entry", () => {
        void this.notifyWakeEntry();
      });
      if (this.on) {
        this.wakeEntryUnlisten = listener;
        const diagnosticsListener = await addPluginListener("phone", "voice-pipeline-diagnostic", (payload: Record<string, unknown>) => {
          try { ingestNativeVoiceDiagnostic(payload); } catch { /* diagnostics only */ }
        });
        if (this.on) this.diagnosticsUnlisten = diagnosticsListener;
        else void diagnosticsListener.unregister().catch(() => {});
      } else void listener.unregister().catch(() => {});
    } catch {
      /* the poll still delivers every handoff */
    } finally {
      this.wakeEntryAttaching = false;
    }
  }

  /** Deliver the native wake handoff immediately instead of waiting for the poll timer. */
  notifyWakeEntry(): Promise<void> | void {
    if (!this.on) return;
    if (this.pollingSince && Date.now() - this.pollingSince < POLL_STUCK_MS) {
      this.wakeEntryQueued = true;
      return;
    }
    return this.poll();
  }

  /** Start the native service once, with bounded exponential recovery on failure. */
  private requestNativeStart(resetUserStop = false): Promise<boolean> {
    if (!this.on || !inTauri()) return Promise.resolve(false);

    if (resetUserStop) {
      this.startRetryAt = 0;
      this.startRetryDelay = START_RETRY_BASE_MS;
    }

    if (this.startAttempt) {
      // If an automatic start was already in flight when the user foregrounded NEX,
      // let it settle before issuing the explicit start that may clear notification Stop.
      if (resetUserStop && !this.startAttemptResetsUserStop) {
        return this.startAttempt.then(() => this.requestNativeStart(true));
      }
      return this.startAttempt;
    }
    if (!resetUserStop && Date.now() < this.startRetryAt) return Promise.resolve(false);

    this.startAttemptResetsUserStop = resetUserStop;
    const attempt = Promise.resolve().then(async (): Promise<boolean> => {
      try {
        const result = await withTimeout(
          invoke<{ ok: boolean; summary: string }>("plugin:phone|start_wake_word", {
            resetUserStop,
          }),
          POLL_STUCK_MS,
          "wake-word start",
        );
        if (!result?.ok) {
          this.lastStartError = result?.summary || "Native wake-word start was refused.";
          this.startRetryAt = Date.now() + this.startRetryDelay;
          this.startRetryDelay = Math.min(this.startRetryDelay * 2, START_RETRY_MAX_MS);
          return false;
        }
        this.lastStartError = "";
        this.startRetryAt = 0;
        this.startRetryDelay = START_RETRY_BASE_MS;
        return true;
      } catch (error) {
        this.lastStartError = String((error as Error)?.message ?? error);
        this.startRetryAt = Date.now() + this.startRetryDelay;
        this.startRetryDelay = Math.min(this.startRetryDelay * 2, START_RETRY_MAX_MS);
        return false;
      } finally {
        // There is a single-flight guard, so no newer attempt can replace this one.
        this.startAttempt = null;
        this.startAttemptResetsUserStop = false;
      }
    });
    this.startAttempt = attempt;
    return attempt;
  }

  /**
   * One poll in flight at a time. A detection's audio rides on exactly one reply, and
   * that ~130 KB reply is slow: with overlapping polls the next, tiny reply overtook it
   * and reported the wake with no audio (live 2026-09-27, 114 ms apart), so it went
   * through unchecked. Bounded, so a reply the bridge drops can't stop polling for good.
   */
  /** Self-rescheduling timer: the delay is the thermal-tier-aware poll interval. */
  private schedulePoll(): void {
    if (!this.on) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined;
      if (!this.on) return;
      void this.probeThermal().finally(() => this.poll()).finally(() => this.schedulePoll());
    }, pollDelayMsFor(this.thermalTier));
  }

  /** Cheap read of the native thermal tier (at most every 10 s); failure keeps the
   *  current tier rather than hammering the bridge. */
  private async probeThermal(): Promise<void> {
    const now = Date.now();
    if (now < this.nextThermalProbeAt) return;
    this.nextThermalProbeAt = now + 10_000;
    try {
      const state = await invoke<{ tier?: string }>("plugin:phone|companion", { action: "state", text: "" });
      if (typeof state?.tier === "string" && state.tier in POLL_MS_HOT) this.thermalTier = state.tier;
    } catch {
      /* bridge unavailable: stay on the current tier */
    }
  }

  private async poll(): Promise<void> {
    if (Date.now() - this.pollingSince < POLL_STUCK_MS) return;
    this.pollingSince = Date.now();
    try {
      await this.pollOnce();
    } finally {
      this.pollingSince = 0;
      // A wake-entry signal that landed while this poll was in flight must not wait for
      // the next timer tick: run one more poll right away.
      if (this.wakeEntryQueued && this.on) {
        this.wakeEntryQueued = false;
        void this.poll();
      }
    }
  }

  private watchClipWait(seq: number): void {
    if (this.clipWaitDiagnostics.has(seq)) return;
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.trace("CLIP_WAIT_START", seq, `timeoutMs=${CLIP_WAIT_MS}`);
    const timer = setTimeout(() => {
      this.clipWaitDiagnostics.delete(seq);
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      this.trace("CLIP_TIMEOUT", seq, `waitedMs=${Math.round(now - startedAt)} timeoutMs=${CLIP_WAIT_MS}`);
      if (this.on) emitWakeDiagnosticToast("[WAKE 1] Clip missing/timeout");
    }, CLIP_WAIT_MS);
    this.clipWaitDiagnostics.set(seq, timer);
  }

  private clearClipWait(seq: number): void {
    const timer = this.clipWaitDiagnostics.get(seq);
    if (timer) clearTimeout(timer);
    this.clipWaitDiagnostics.delete(seq);
  }

  /** Safe, boolean/sequence-only snapshot of the native poll state, read before any gate mutates JS state. */
  private missingPreGateState(seq: number, st: { pending?: unknown; nativeHandoff?: unknown; speech?: unknown; listening?: unknown; pausedForSpeech?: unknown; stoppedByUser?: unknown }) {
    if (seq <= 0) return {};
    const bool = (value: unknown) => typeof value === "boolean" ? value : undefined;
    return {
      pending: bool(st.pending),
      nativeHandoff: bool(st.nativeHandoff),
      nativeHandoffType: typeof st.nativeHandoff,
      speech: bool(st.speech),
      listening: bool(st.listening),
      pausedForSpeech: bool(st.pausedForSpeech),
      stoppedByUser: bool(st.stoppedByUser),
      listenerOn: this.on,
      handling: this.handling,
      lastSeq: this.lastSeq,
      pendingHandledSeq: this.pendingHandledSeq,
      waitingForClipSeq: this.clipWaitDiagnostics.has(seq) ? seq : null,
    };
  }

  private recordHandoffDisposition(input: {
    phase: "poll" | "onwake_entry" | "early_return" | "preblob";
    disposition?: "dispatch" | "stopped_by_user" | "paused_for_speech" | "pending_handled" | "baseline" | "sequence_not_advanced" | "listener_off" | "already_handling" | "busy_cancelled" | "no_clip" | "no_speech" | "listener_stopped";
    outcome?: "continue" | "busy_cancelled" | "no_clip" | "no_speech" | "listener_stopped";
    seq: number;
    state?: {
      pending?: boolean; nativeHandoff?: boolean; speech?: boolean; listening?: boolean;
      pausedForSpeech?: boolean; stoppedByUser?: boolean; preRoll?: string;
    };
  }): void {
    const st = input.state;
    recordVoiceDiagnostic({
      source: "JS", turnId: input.seq, stage: "HANDOFF_DISPOSITION",
      status: input.phase === "poll" && input.disposition !== "dispatch" || input.phase === "early_return" || input.phase === "preblob" && input.outcome !== "continue" ? "skipped" : "success",
      phase: input.phase,
      ...(input.disposition ? { disposition: input.disposition } : {}),
      ...(input.outcome ? { outcome: input.outcome } : {}),
      seq: input.seq,
      ...(typeof st?.pending === "boolean" ? { pending: st.pending } : {}),
      ...(typeof st?.nativeHandoff === "boolean" ? { nativeHandoff: st.nativeHandoff } : {}),
      ...(typeof st?.speech === "boolean" ? { speech: st.speech } : {}),
      ...(typeof st?.listening === "boolean" ? { listening: st.listening } : {}),
      ...(typeof st?.pausedForSpeech === "boolean" ? { pausedForSpeech: st.pausedForSpeech } : {}),
      ...(typeof st?.stoppedByUser === "boolean" ? { stoppedByUser: st.stoppedByUser } : {}),
      listenerOn: this.on,
      handling: this.handling,
      lastSeq: this.lastSeq,
      pendingHandledSeq: this.pendingHandledSeq,
      waitingForClipSeq: this.clipWaitDiagnostics.has(input.seq) ? input.seq : null,
      hasAttachedClip: Boolean(st?.preRoll),
      ...(st?.preRoll ? { encodedLength: st.preRoll.length } : {}),
    });
  }

  private async pollOnce(): Promise<void> {
    if (!this.firstPollDiagnostic) {
      this.firstPollDiagnostic = true;
      emitWakeDiagnosticToast("[WAKE PROBE] first JS poll entered");
      this.nativeAck(this.lastSeq > 0 ? this.lastSeq : "boot", "JS_FIRST_POLL");
    }
    // Skip while onWake() is handling a command — it polls for the clip itself. But never trust
    // that flag indefinitely: if it has been set longer than a whole cycle could
    // possibly take, something wedged and this is the only code left running that
    // can notice (see the stuck-listener note above).
    if (this.handling) {
      if (Date.now() - this.handlingSince < HANDLING_MAX_MS) return;
      // Stage-aware: once the command is delivered, the time is the assistant's (its reply and
      // TTS hold busy). Only a delivery that is pending while nothing is busy is capture/handoff
      // stuck time; that case still falls through to the bounded restart below.
      if (this.deliveringAbort !== null && this.deliveringAbort === this.transcriptAbort &&
          !this.deliveringAbort.signal.aborted && this.opts.isBusy()) return;
      this.transcriptAbort?.abort();
      this.handling = false;
      this.opts.onStatus?.("idle");
      this.opts.onError?.("Wake word got stuck mid-command — restarting the listener.");
      void this.requestNativeStart(false);
      return;
    }
    type WakeState = {
      seq?: number;
      listening?: boolean;
      pending?: boolean;
      stoppedByUser?: boolean;
      pausedForSpeech?: boolean;
      nativeHandoff?: boolean;
      preRoll?: string;
      speech?: boolean;
      nativeSpeech?: NativeSpeechState;
    };
    let st: WakeState | null = null;
    try {
      const pollAttemptId = ++this.pollAttemptId;
      if (!this.controlAckSent) {
        this.controlAckSent = true;
        this.nativeAck(this.lastSeq > 0 ? this.lastSeq : "boot", "ACK_CONTROL_BEFORE_POLL", `attempt=${pollAttemptId}`);
      }
      st = (await invoke("plugin:phone|poll_wake_word")) as WakeState;
    } catch (error) {
      const reason = String((error as Error)?.message ?? error).slice(0, 64);
      this.nativeAck(this.lastSeq > 0 ? this.lastSeq : "boot", "JS_POLL_REJECTED", reason);
      return; // transient bridge hiccup — just try again next tick
    }
    if (!st || !this.on) return;
    const seq = typeof st.seq === "number" ? st.seq : 0;
    let pollDispositionRecorded = false;
    const recordPollDisposition = (disposition: "dispatch" | "stopped_by_user" | "paused_for_speech" | "pending_handled" | "baseline" | "sequence_not_advanced") => {
      if (!st?.preRoll || pollDispositionRecorded) return;
      pollDispositionRecorded = true;
      this.recordHandoffDisposition({ phase: "poll", disposition, seq, state: st });
    };
    const clipState = `${seq}:${Boolean(st.preRoll)}`;
    if (clipState !== this.lastClipPollState) {
      this.lastClipPollState = clipState;
      // Pre-gate snapshot: taken before any handoff gate, dedupe or sequence mutation below.
      recordVoiceDiagnostic({ source: "JS", turnId: seq, stage: st.preRoll ? "CLIP_POLL_ATTACHED" : "CLIP_POLL_MISSING", status: st.preRoll ? "success" : "empty", reasonCode: st.preRoll ? "none" : "clip_missing", encodedLength: st.preRoll?.length, ...(st.preRoll ? {} : this.missingPreGateState(seq, st)) });
    }
    if (!this.firstPollDiagnostic || st.pending || st.preRoll) {
      const ackKey = `${seq}:${Boolean(st.preRoll)}`;
      if (!this.nativePollAcks.has(ackKey)) {
        this.nativePollAcks.add(ackKey);
        this.nativeAck(seq || "boot", "JS_POLL_RESOLVED", `hasPreRoll=${Boolean(st.preRoll)} preRollChars=${st.preRoll?.length ?? 0} speech=${String(st.speech)} handoff=${Boolean(st.nativeHandoff)}`);
      }
    }
    this.trace("JS_POLL", seq, `pending=${Boolean(st.pending)} preRoll=${Boolean(st.preRoll)} nativeHandoff=${Boolean(st.nativeHandoff)}`);
    if (st.stoppedByUser) {
      recordPollDisposition("stopped_by_user");
      // The notification Stop is authoritative. Polling must never undo it; a
      // foreground resume is the only automatic path allowed to clear this flag.
      if (this.lastSeq < 0 || seq > this.lastSeq) this.lastSeq = seq;
      if (st.pending && seq > 0) this.pendingHandledSeq = seq;
      this.notListeningStreak = 0;
      return;
    }
    if (st.nativeHandoff && st.pending && seq > 0 && this.pendingHandledSeq !== seq) {
      // Kotlin has already captured the command on its app-owned AudioRecord. Wait for
      // the durable PCM clip, then use the configured cloud/offline STT path; never start
      // the platform SpeechRecognizer from this wake handoff.
      // Capture may still be finalizing; retain the sequence as pending and poll again.
      // Do not mark it handled until its PCM is available.
      if (!st.preRoll) {
        this.watchClipWait(seq);
        return;
      }
      recordPollDisposition("dispatch");
      this.clearClipWait(seq);
      this.notListeningStreak = 0;
      this.lastSeq = Math.max(this.lastSeq, seq);
      this.pendingHandledSeq = seq;
      this.dispatchWake({ wav: st.preRoll, speech: st.speech !== false, nativeHandoff: true, seq });
      return;
    }
    // A paused poll with a captured clip for a still-unhandled pending sequence falls
    // through to the pending-clip dispatch below (same handoff path, once per seq). A paused
    // poll without that clip never marks the sequence handled: the clip may still arrive.
    const pausedClipForPendingSeq = Boolean(st.pausedForSpeech && st.pending && st.preRoll && seq > 0 && this.pendingHandledSeq !== seq);
    if (st.pausedForSpeech && !pausedClipForPendingSeq) {
      recordPollDisposition("paused_for_speech");
      // Ignore stale detections gathered just before playback paused the recorder;
      // they must not be transcribed as new user speech after NEX finishes.
      if (this.lastSeq < 0 || seq > this.lastSeq) this.lastSeq = seq;
      this.notListeningStreak = 0;
      return;
    }

    // A native detection can arrive while Android is resuming a cold WebView. In that
    // case seq is already the first poll's baseline, so only the durable pending bit
    // tells us there is still a clip waiting. Mark it before dispatch so repeated polls
    // cannot deliver the same detection twice.
    if (st.pending && seq > 0 && this.pendingHandledSeq !== seq) {
      recordPollDisposition("dispatch");
      this.clearClipWait(seq);
      this.lastSeq = Math.max(this.lastSeq, seq);
      this.pendingHandledSeq = seq;
      this.dispatchWake(st.preRoll ? { wav: st.preRoll, speech: st.speech !== false, seq } : undefined, seq);
      return;
    }
    if (this.lastSeq < 0) {
      recordPollDisposition("baseline");
      this.lastSeq = seq; // first poll: baseline, don't react to consumed detections
    } else if (seq > this.lastSeq) {
      recordPollDisposition("dispatch");
      this.clearClipWait(seq);
      this.lastSeq = seq;
      this.pendingHandledSeq = seq;
      this.dispatchWake(st.preRoll ? { wav: st.preRoll, speech: st.speech !== false, seq } : undefined, seq);
      return;
    }
    if (st.preRoll && !pollDispositionRecorded) {
      recordPollDisposition(st.pending && seq > 0 && this.pendingHandledSeq === seq ? "pending_handled" : "sequence_not_advanced");
    }
    if (st.listening) {
      this.notListeningStreak = 0;
    } else {
      // Engine isn't up — request a single-flight start with backoff. Only surface a
      // fatal if it stays down for a sustained stretch (~6s), not during a cold start.
      this.notListeningStreak += 1;
      void this.requestNativeStart(false);
      if (this.notListeningStreak === 20) {
        this.opts.onFatal?.(
          this.lastStartError
            ? `Could not start on-device wake word — native service start failed: ${this.lastStartError}`
            : "Could not start on-device wake word — native service reports that wake capture is not listening.",
        );
      }
    }
  }

  private dispatchWake(clip?: Clip, diagnosticTraceId: number = clip?.seq ?? 0): void {
    void this.onWake(clip, diagnosticTraceId).catch((error) => {
      // Polling dispatches this work fire-and-forget. Keep callback/cleanup failures
      // from becoming an unhandled rejection that escapes the wake listener.
      try { this.opts.onError?.(String((error as Error)?.message ?? error)); } catch { /* best effort */ }
    });
  }

  private async onWake(clip?: Clip, diagnosticTraceId: number = clip?.seq ?? 0): Promise<void> {
    const entryState = { ...(clip ? { preRoll: clip.wav, speech: clip.speech } : {}) };
    this.recordHandoffDisposition({ phase: "onwake_entry", seq: diagnosticTraceId, state: entryState });
    if (!this.on || this.handling) {
      this.recordHandoffDisposition({
        phase: "early_return", disposition: !this.on ? "listener_off" : "already_handling",
        seq: diagnosticTraceId, state: entryState,
      });
      return;
    }
    this.handling = true;
    recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "WAKE_DETECTED", status: "success" });
    this.trace("WAKE_HANDLING_START", diagnosticTraceId);
    this.nativeAck(diagnosticTraceId, "JS_ONWAKE_ENTER");
    this.handlingSince = Date.now();
    const wakeStartedAt = this.handlingSince;
    const abort = new AbortController();
    this.transcriptAbort?.abort();
    this.transcriptAbort = abort;
    let dispatched = false;
    let ownsStatus = false;
    let terminalOutcome: "success" | "empty" | "error" | "timeout" | "cancelled" = "error";
    try {
      // Native has already beeped and buzzed, so a wake heard while NEX is busy can't
      // just be dropped: that reads as "it heard me and ignored me" (2026-12-04). onBusy
      // says why, or makes room by cutting a spoken reply short.
      if (this.opts.isBusy() && !(await this.opts.onBusy?.())) {
        this.recordHandoffDisposition({ phase: "preblob", outcome: "busy_cancelled", seq: diagnosticTraceId, state: entryState });
        terminalOutcome = "cancelled";
        return;
      }
      if (!this.on) {
        this.recordHandoffDisposition({ phase: "preblob", outcome: "listener_stopped", seq: diagnosticTraceId, state: entryState });
        terminalOutcome = "cancelled";
        return;
      }
      // Light the HUD "listening" state the INSTANT we pick up the wake — the command is
      // still being recorded natively, and silence here would feel dead.
      ownsStatus = true;
      this.opts.onStatus?.("listening");
      const c = clip ?? (await this.fetchClip());
      const heardAt = Date.now();
      if (c) {
        this.trace("CLIP_ATTACHED", diagnosticTraceId, `seq=${c.seq ?? "unknown"} bytesBase64=${c.wav.length}`);
        const kb = Math.max(0, Math.round((c.wav.length * 0.75) / 1024));
        emitWakeDiagnosticToast(`[WAKE 1] Clip received: ${kb} KB | handoff=${Boolean(c.nativeHandoff)} | seq=${c.seq ?? "unknown"}`);
      } else {
        emitWakeDiagnosticToast("[WAKE 1] Clip missing/timeout");
      }
      // No clip (a lost reply), or nothing said after the wake: don't pay the recogniser
      // to invent a phantom command.
      const preBlobOutcome = !c ? "no_clip" : !c.speech ? "no_speech" : !this.on ? "listener_stopped" : "continue";
      this.recordHandoffDisposition({
        phase: "preblob", outcome: preBlobOutcome, seq: diagnosticTraceId,
        state: c ? { preRoll: c.wav, speech: c.speech } : undefined,
      });
      if (!c || !c.speech || !this.on) {
        terminalOutcome = !this.on ? "cancelled" : !c ? "error" : "empty";
        this.nativeAck(diagnosticTraceId, "JS_COMMAND_DROPPED", `reason=${!c ? "clip-missing" : !c.speech ? "speech-false" : "listener-stopped"}`);
        return;
      }

      this.opts.onStatus?.("thinking");
      let sttStartedAt = 0;
      let text = "";
      let wav: Blob;
      try {
        const bytes = base64ToBytes(c.wav);
        if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" ||
            String.fromCharCode(...bytes.subarray(8, 12)) !== "WAVE") {
          throw new Error("Wake clip is not a valid WAV payload.");
        }
        wav = new Blob([bytes], { type: "audio/wav" });
        if (!wav.size) throw new Error("Wake clip decoded to empty audio.");
        recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "CLIP_BLOB_OK", status: "success", bytes: wav.size });
        this.nativeAck(diagnosticTraceId, "JS_BLOB_OK", `size=${wav.size} type=${wav.type}`);
      } catch (blobError) {
        recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "CLIP_BLOB_ERROR", status: "error", reasonCode: "invalid_wav" });
        terminalOutcome = "error";
        this.nativeAck(diagnosticTraceId, "JS_BLOB_ERROR", String((blobError as Error)?.message ?? blobError).slice(0, 64));
        throw blobError;
      }
      // A receipt confirms validated bytes and a successfully constructed Blob. It is
      // deliberately separate from TURN_COMPLETE; native retains the clip until terminal.
      if (c.nativeHandoff && typeof c.seq === "number" && c.seq > 0) {
        let receiptAck: { ok?: boolean };
        try {
          receiptAck = await withTimeout(
            invoke<{ ok?: boolean }>("plugin:phone|poll_wake_word", { action: "clip_received", seq: c.seq }),
            POLL_STUCK_MS,
            "clip receipt acknowledgement",
          );
        } catch (error) {
          recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "CLIP_RECEIPT_ACK_ERROR", status: "error", reasonCode: "receipt_transport" });
          throw error;
        }
        if (receiptAck?.ok !== true) {
          recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "CLIP_RECEIPT_ACK_ERROR", status: "error", reasonCode: "receipt_rejected" });
          throw new Error("Native wake clip receipt was rejected as stale.");
        }
        recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "CLIP_RECEIPT_ACK_OK", status: "success" });
      }
      try {
        this.nativeAck(diagnosticTraceId, "JS_STT_START", "provider=configured");
        sttStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "STT_START", status: "success" });
        this.trace("STT_START", diagnosticTraceId);
        // The hint is the name alone, never the command prompt's "Hey Nex": Whisper can
        // echo its prompt, and an echo of "Jarvis" has no greeting, so it can't pass the
        // wake check on its own.
        text = await withTimeout(
          this.transcribeBlob(wav, { prompt: "سلام نکس، گفتگوی فارسی با املای دقیق.", signal: abort.signal }),
          30_000,
          "wake STT",
        );
      } catch (e) {
        const reason = (e as Error)?.message || String(e);
        const timedOut = reason.includes("wake STT timed out");
        if (timedOut) {
          terminalOutcome = "timeout";
          abort.abort();
        } else {
          terminalOutcome = abort.signal.aborted ? "cancelled" : "error";
        }
        recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: timedOut ? "STT_TIMEOUT" : "STT_ERROR", status: timedOut ? "timeout" : "error", durationMs: (typeof performance !== "undefined" ? performance.now() : Date.now()) - sttStartedAt, reasonCode: timedOut ? "stt_timeout" : "stt_provider_error" });
        // Track W: the utterance was lost at STT. One content-free count, only for the STT_ERROR stage.
        if (!timedOut) countWordLoss("word_lost_stt_error");
        this.trace("STT_RESULT", diagnosticTraceId, `error=${reason.slice(0, 80)} aborted=${abort.signal.aborted}`);
        this.nativeAck(diagnosticTraceId, abort.signal.aborted ? "JS_STT_ABORT" : "JS_STT_ERROR", reason.slice(0, 64));
        emitWakeDiagnosticToast(abort.signal.aborted
          ? "[WAKE 3] STT timeout/abort"
          : `[WAKE 3] STT error: ${reason.slice(0, 96)}`);
        if (!abort.signal.aborted) this.opts.onError?.(reason);
        return;
      }
      if (!this.on || abort.signal.aborted) {
        this.nativeAck(diagnosticTraceId, "JS_STT_ABORT", "reason=listener-stopped-or-aborted");
        emitWakeDiagnosticToast("[WAKE 3] STT timeout/abort");
        return;
      }
      recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: text.trim() ? "STT_SUCCESS" : "STT_EMPTY", status: text.trim() ? "success" : "empty", durationMs: (typeof performance !== "undefined" ? performance.now() : Date.now()) - sttStartedAt, textLength: text.trim().length, reasonCode: text.trim() ? "none" : "stt_empty" });
      this.trace("STT_RESULT", diagnosticTraceId, `textLength=${text.trim().length}`);
      this.nativeAck(diagnosticTraceId, text.trim() ? "JS_STT_SUCCESS" : "JS_STT_EMPTY", `textLength=${text.trim().length}`);
      if (!text.trim()) emitWakeDiagnosticToast("[WAKE 3] STT empty transcript");
      else emitWakeDiagnosticToast(`[WAKE 3] STT success | textLength=${text.trim().length}`);

      // The on-device model also fires on conversation that only sounds close (live
      // 2026-09-26), and its scores can't tell them apart: genuine wakes on this phone
      // scored as low as 0.37. So a command counts only if "Hey Nex" is in the clip.
      if (!this.on || abort.signal.aborted || !text.trim()) {
        terminalOutcome = !this.on || abort.signal.aborted ? "cancelled" : "empty";
        this.nativeAck(diagnosticTraceId, "JS_COMMAND_DROPPED", `reason=${!this.on ? "listener-stopped" : abort.signal.aborted ? "aborted" : "empty-transcript"}`);
        return;
      }
      const clean = commandFromWakeTranscript(text, c.nativeHandoff === true);
      if (clean === null) {
        terminalOutcome = "empty";
        this.trace("DROP", diagnosticTraceId, "reason=transcript-filter");
        this.nativeAck(diagnosticTraceId, "JS_FILTERED", "reason=transcript-filter");
        emitWakeDiagnosticToast("[WAKE 3F] Transcript filtered: wake phrase mismatch");
        console.info("[wake] ignored — transcript did not contain a wake phrase");
        return;
      }
      // Drop empty commands and Whisper's stock silence hallucinations ("thank you",
      // "thanks for watching", …) so a wake with no real command doesn't fire a phantom turn.
      if (clean && !isNoiseTranscript(clean) && this.on) {
        this.opts.onStatus?.("idle");
        dispatched = true;
        this.trace("COMMAND", diagnosticTraceId, `textLength=${clean.length}`);
        // NEX-M7-05 step 3: the latency turn is captured at dispatch START. sendMessage can resolve after
        // playback, and the latency turn may finish during that wait, so success must not re-read it.
        const latencyTurnAtDispatch = currentLatencyTurn();
        recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "COMMAND_DISPATCH_START", status: "success", textLength: clean.length });
        let delivered: boolean | void;
        this.deliveringAbort = abort;
        try { delivered = await this.opts.onCommand(clean, { heardAt, transcribedAt: Date.now() }); }
        catch (error) {
          recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "COMMAND_DISPATCH_ERROR", status: "error", reasonCode: "command_delivery_rejected" });
          throw error;
        }
        finally {
          if (this.deliveringAbort === abort) this.deliveringAbort = null;
        }
        if (delivered === false) {
          recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "COMMAND_DISPATCH_ERROR", status: "error", reasonCode: "command_delivery_rejected" });
        } else {
          // Success is tied to the latency turn, never to the wake trace id alone.
          recordVoiceDiagnostic({
            source: "JS",
            turnId: latencyTurnAtDispatch === null ? null : String(latencyTurnAtDispatch),
            stage: "COMMAND_DISPATCH_SUCCESS", status: "success",
            reasonCode: latencyTurnAtDispatch === null ? "no_latency_turn" : "none",
          });
        }
        terminalOutcome = delivered === false ? "error" : "success";
        this.nativeAck(diagnosticTraceId, "JS_COMMAND_DELIVERED", `textLength=${clean.length}`);
      } else {
        terminalOutcome = "empty";
        this.nativeAck(diagnosticTraceId, "JS_COMMAND_DROPPED", `reason=${!clean ? "empty-command" : isNoiseTranscript(clean) ? "noise-filter" : "listener-stopped"}`);
      }
    } finally {
      this.nativeAck(diagnosticTraceId, "JS_FINALLY", `dispatched=${dispatched}`);
      if (this.transcriptAbort === abort) {
        this.trace("CLEANUP", diagnosticTraceId, `dispatched=${dispatched} reason=onWake-finally`);
        this.transcriptAbort = null;
        if (this.on && ownsStatus && !dispatched) this.opts.onStatus?.("idle");
        this.handling = false;
        // Auto-wake PCM terminal state is acknowledged to the service; native alone
        // releases wake ownership/rearms. A foreground conversation lease can defer it.
        if (diagnosticTraceId > 0) {
          try {
            const deferRearm = Boolean(this.opts.deferRearm?.());
            const completionPromise = invoke<{ ok?: boolean }>("plugin:phone|poll_wake_word", {
              action: "turn_complete", seq: diagnosticTraceId, outcome: terminalOutcome, deferRearm,
            });
            recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "TURN_COMPLETE_SENT", status: "success" });
            const ack = await withTimeout(completionPromise, POLL_STUCK_MS, "wake turn completion acknowledgement");
            if (ack?.ok === true) recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "TURN_COMPLETE_ACK_OK", status: "success" });
            else {
              recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "TURN_COMPLETE_ACK_ERROR", status: "error", reasonCode: "turn_ack_rejected" });
              this.nativeAck(diagnosticTraceId, "JS_TURN_ACK_STALE", terminalOutcome);
            }
          } catch (error) {
            recordVoiceDiagnostic({ source: "JS", turnId: diagnosticTraceId, stage: "TURN_COMPLETE_ACK_ERROR", status: "error", reasonCode: "turn_ack_transport" });
            // Bounded native watchdog owns cleanup if the terminal IPC is lost.
            this.opts.onError?.(`Wake turn completion acknowledgement failed: ${String((error as Error)?.message ?? error)}`);
          }
        } else if (this.on) {
          // Non-sequenced legacy callers retain the generic service-start recovery.
          await this.requestNativeStart(false);
        }
        emitWakeDiagnosticToast(`[WAKE 5] Turn finalized (${terminalOutcome}) | elapsed=${Date.now() - wakeStartedAt} ms`);
      }
    }
  }

  private transcribeBlob(
    blob: Blob,
    o?: { prompt?: string; signal?: AbortSignal },
  ): Promise<string> {
    if (this.opts.transcribe) return this.opts.transcribe(blob, o);
    const key = (this.opts.groqKey || "").trim();
    if (!key) {
      return Promise.reject(
        new Error("Add a Groq API key to transcribe commands after “Hey Nex”."),
      );
    }
    return transcribe(blob, { groqKey: key, ...o });
  }

  /** The clip, which the engine hands over once the command has ended. */
  private async fetchClip(): Promise<Clip | undefined> {
    const until = Date.now() + CLIP_WAIT_MS;
    while (this.on && Date.now() < until) {
      try {
        // Bounded: the bridge can drop a reply, and an unanswered await would wedge us.
        const st = (await withTimeout(
          invoke("plugin:phone|poll_wake_word"),
          POLL_STUCK_MS,
          "wake poll",
        )) as { preRoll?: string; speech?: boolean; nativeHandoff?: boolean; seq?: number } | null;
        if (st?.preRoll) return { wav: st.preRoll, speech: st.speech !== false, nativeHandoff: st.nativeHandoff === true, seq: st.seq };
      } catch {
        // try again
      }
      await sleep(POLL_MS);
    }
    console.warn("[wake] the command clip never arrived");
    return undefined;
  }

}

// ── App-global singleton ──────────────────────────────────────────────────────
// The wake engine is a single, app-lived resource backed by an Android foreground
// service — it's meant to OUTLIVE the React component tree, not be spun up and torn
// down on every effect run. Tying its lifecycle to a useEffect's mount/cleanup was
// the actual root-cause bug: React StrictMode (main.jsx) and rapid startup
// re-renders mount → unmount → remount the effect, so a transient listener's async
// native boot got torn down mid-flight, orphaning Tauri IPC callbacks ("[TAURI]
// Couldn't find callback id …") and hanging boot() before start_wake_word ever
// dispatched. This manager dedupes by config signature so EXACTLY ONE engine boots
// no matter how many times the effect re-runs, and it only stops when the caller
// explicitly asks (wake word turned off, or every credential removed).
let current: WakeWordListener | null = null;
let currentSig: string | null = null;

/** Cheap, non-secret signature of the config that would change the engine. */
function sigOf(opts: WakeWordOpts): string {
  const s = `${opts.groqKey || ""} ${opts.vertexSaJson || ""}`;
  let h = 5381;
  for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

/**
 * Idempotently reconcile the wake engine to the desired state. Pass `null` to turn
 * it off. SAFE TO CALL ON EVERY RENDER: re-invoking with the same config is a no-op,
 * so it doesn't matter how many times (or how erratically) a React effect fires it.
 * Do NOT wire this to an effect's cleanup — let it own the lifecycle across renders.
 */
export function syncWakeWord(opts: WakeWordOpts | null): void {
  if (!inTauri()) return;
  if (!opts || (!opts.transcribe && !(opts.groqKey || "").trim() && !(opts.vertexSaJson || "").trim())) {
    if (current) {
      current.stop();
      current = null;
      currentSig = null;
    }
    return;
  }
  const sig = sigOf(opts);
  if (current && currentSig === sig) return; // already running with this exact config
  current?.stop();
  current = new WakeWordListener(opts);
  currentSig = sig;
  current.start();
}
