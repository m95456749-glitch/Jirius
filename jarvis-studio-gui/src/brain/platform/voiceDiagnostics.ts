export type VoiceDiagnosticSource = "NATIVE" | "JS";
export type VoiceDiagnosticStatus = "success" | "empty" | "error" | "timeout" | "skipped";

export type VoiceDiagnosticStage =
  | "LISTEN_START" | "LISTEN_READY" | "WAKE_DETECTED" | "CAPTURE_START" | "CAPTURE_END"
  | "PREROLL_READY" | "CLIP_POLL_ATTACHED" | "CLIP_POLL_MISSING" | "CLIP_POLL_RESULT" | "CLIP_BLOB_OK" | "CLIP_BLOB_ERROR"
  | "CLIP_RECEIPT_ACK_OK" | "CLIP_RECEIPT_ACK_ERROR" | "STT_START" | "STT_SUCCESS"
  | "STT_EMPTY" | "STT_ERROR" | "STT_TIMEOUT" | "COMMAND_DISPATCH_START"
  | "COMMAND_DISPATCH_SUCCESS" | "COMMAND_DISPATCH_ERROR" | "TURN_COMPLETE_SENT"
  | "TURN_COMPLETE_ACK_OK" | "TURN_COMPLETE_ACK_ERROR" | "WATCHDOG_FIRED"
  | "REARM_REQUESTED" | "REARM_EXECUTED" | "REARM_SKIPPED" | "REARM_ERROR"
  | "HANDOFF_DISPOSITION" | "LATENCY_MARK"
  | "CAPTURE_REQUESTED"
  | "CAPTURE_LEASE_ACQUIRE"
  | "CAPTURE_LEASE_RELEASE"
  | "FOLLOW_UP_REQUESTED" | "FOLLOW_UP_READY" | "FOLLOW_UP_FIRST_PCM_FRAME" | "FOLLOW_UP_RESULT"
  | "WAKE_STANDBY_RESTORED"
  | "AUDIORECORD_CREATE_START"
  | "AUDIORECORD_CREATE_END"
  | "AUDIORECORD_INITIALIZED"
  | "AUDIORECORD_INIT_ERROR"
  | "START_RECORDING_START"
  | "START_RECORDING_END"
  | "FIRST_PCM_FRAME"
  | "SPEECH_STARTED"
  | "LAST_SPEECH"
  | "STOP_REQUESTED"
  | "READER_STOPPED"
  | "WAV_READY"
  | "CAPTURE_CANCELLED"
  | "CAPTURE_ERROR";

export type HandoffPhase = "poll" | "onwake_entry" | "early_return" | "preblob";
export type HandoffDisposition =
  | "dispatch" | "stopped_by_user" | "paused_for_speech"
  | "pending_handled" | "baseline" | "sequence_not_advanced"
  | "listener_off" | "already_handling" | "busy_cancelled" | "no_clip"
  | "no_speech" | "listener_stopped" | "continue";

export interface VoiceDiagnosticEvent {
  id: number;
  monotonicMs: number;
  source: VoiceDiagnosticSource;
  turnId: string | null;
  stage: VoiceDiagnosticStage;
  status: VoiceDiagnosticStatus;
  durationMs?: number;
  reasonCode: string;
  bytes?: number;
  encodedLength?: number;
  textLength?: number;
  /** Outstanding capture-lease requests (CAPTURE_LEASE_* only). A separate field, never reused. */
  count?: number;
  phase?: HandoffPhase;
  disposition?: HandoffDisposition;
  outcome?: HandoffDisposition;
  seq?: number;
  pending?: boolean;
  nativeHandoff?: boolean;
  speech?: boolean;
  listening?: boolean;
  pausedForSpeech?: boolean;
  stoppedByUser?: boolean;
  listenerOn?: boolean;
  handling?: boolean;
  lastSeq?: number;
  pendingHandledSeq?: number;
  waitingForClipSeq?: number | null;
  hasAttachedClip?: boolean;
  nativeHandoffType?: string;
  mark?: string;
}

export interface VoiceDiagnosticInput {
  source: VoiceDiagnosticSource;
  turnId?: string | number | null;
  stage: VoiceDiagnosticStage;
  status: VoiceDiagnosticStatus;
  durationMs?: number;
  reasonCode?: string;
  bytes?: number;
  encodedLength?: number;
  textLength?: number;
  count?: number;
  phase?: HandoffPhase;
  disposition?: HandoffDisposition;
  outcome?: HandoffDisposition;
  seq?: number;
  pending?: boolean;
  nativeHandoff?: boolean;
  speech?: boolean;
  listening?: boolean;
  pausedForSpeech?: boolean;
  stoppedByUser?: boolean;
  listenerOn?: boolean;
  handling?: boolean;
  lastSeq?: number;
  pendingHandledSeq?: number;
  waitingForClipSeq?: number | null;
  hasAttachedClip?: boolean;
  // Callers may have richer objects; the store deliberately ignores unknown fields.
  [untrustedField: string]: unknown;
}

export const VOICE_DIAGNOSTIC_LIMIT = 300;
const HANDOFF_DISPOSITIONS = new Set<HandoffDisposition>([
  "dispatch", "stopped_by_user", "paused_for_speech", "pending_handled",
  "baseline", "sequence_not_advanced", "listener_off", "already_handling", "busy_cancelled",
  "no_clip", "no_speech", "listener_stopped", "continue",
]);
const ALLOWED_REASONS = new Set([
  "none", "unknown", "clip_missing", "invalid_wav", "blob_create_failed", "receipt_rejected",
  "receipt_transport", "stt_empty", "stt_timeout", "stt_provider_error", "wake_phrase_missing",
  "command_empty", "command_delivery_rejected", "listener_stopped", "turn_ack_rejected",
  "turn_ack_transport", "capture_failed", "foreground_start_failed", "permission_denied",
  "watchdog_timeout", "lease_active", "audio_lifecycle_fence", "microphone_busy", "rearm_error",
  "cancelled", "noise_filtered", "rearm_guard", "state_changed",
  // NEX-M7-04 native capture reasons (fixed strings only; no free text).
  "audio_record_init_failed", "start_recording_failed", "start_failed", "read_failed",
  // NEX-M7-05 lease outcomes (fixed strings).
  "lease_not_held", "no_latency_turn", "captured", "idle",
]);
const listeners = new Set<(events: readonly VoiceDiagnosticEvent[]) => void>();
const terminalToastKeys = new Set<string>();
let events: VoiceDiagnosticEvent[] = [];
let nextId = 1;
let lastMonotonic = 0;
let nativeClockOffset: number | null = null;

function monotonicNow(): number {
  try {
    const raw = typeof performance !== "undefined" && Number.isFinite(performance.now())
      ? performance.now() : Date.now();
    // Keep timestamps increasing if a platform clock is coarse or a test clock rewinds.
    lastMonotonic = Math.max(raw, lastMonotonic + 0.001);
    return lastMonotonic;
  } catch {
    lastMonotonic += 1;
    return lastMonotonic;
  }
}

function safeTurnId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const candidate = String(value);
  return /^[0-9A-Za-z_-]{1,40}$/.test(candidate) ? candidate : null;
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(Math.round(value), 2_147_483_647)
    : undefined;
}

function safeSequence(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= -1
    ? Math.min(value, 2_147_483_647)
    : undefined;
}

function safeHandoffDisposition(value: unknown): HandoffDisposition | undefined {
  return typeof value === "string" && HANDOFF_DISPOSITIONS.has(value as HandoffDisposition)
    ? value as HandoffDisposition : undefined;
}

const VALUE_TYPES = new Set(["boolean", "undefined", "string", "number", "object", "function", "bigint", "symbol"]);
function safeValueType(value: unknown): string {
  return typeof value === "string" && VALUE_TYPES.has(value) ? value : "other";
}

/** Allow-listed booleans and sequence numbers only; absent or wrong-typed values stay undefined. */
function copyNativeStateFields(event: VoiceDiagnosticEvent, input: VoiceDiagnosticInput): void {
  for (const key of ["pending", "nativeHandoff", "speech", "listening", "pausedForSpeech", "stoppedByUser", "listenerOn", "handling", "hasAttachedClip"] as const) {
    if (typeof input[key] === "boolean") event[key] = input[key];
  }
  for (const key of ["seq", "lastSeq", "pendingHandledSeq"] as const) {
    const value = safeSequence(input[key]);
    if (value !== undefined) event[key] = value;
  }
  if (input.waitingForClipSeq === null) event.waitingForClipSeq = null;
  else {
    const waitingForClipSeq = safeSequence(input.waitingForClipSeq);
    if (waitingForClipSeq !== undefined) event.waitingForClipSeq = waitingForClipSeq;
  }
}

function safeReason(value: unknown): string {
  return typeof value === "string" && ALLOWED_REASONS.has(value) ? value : "unknown";
}

function publish(): void {
  const snapshot = events.slice();
  for (const listener of [...listeners]) {
    try {
      const result = listener(snapshot) as unknown;
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        void Promise.resolve(result).catch(() => {});
      }
    } catch { /* a diagnostics viewer cannot affect capture */ }
  }
}

/** In-memory only, bounded, allow-listed event store. Never throws into the voice path. */
export function recordVoiceDiagnostic(input: VoiceDiagnosticInput): VoiceDiagnosticEvent | null {
  try {
    if (!isStage(input.stage) || !isStatus(input.status)) return null;
    const event: VoiceDiagnosticEvent = {
      id: nextId++,
      monotonicMs: monotonicNow(),
      source: input.source === "NATIVE" ? "NATIVE" : "JS",
      turnId: safeTurnId(input.turnId),
      stage: input.stage,
      status: input.status,
      reasonCode: safeReason(input.reasonCode ?? "none"),
    };
    if (input.stage === "LATENCY_MARK" && typeof input.mark === "string" && /^[a-z_]{1,32}$/.test(input.mark)) event.mark = input.mark;
    const durationMs = safeNumber(input.durationMs);
    const bytes = safeNumber(input.bytes);
    const encodedLength = safeNumber(input.encodedLength);
    const textLength = safeNumber(input.textLength);
    if (durationMs !== undefined) event.durationMs = durationMs;
    if (bytes !== undefined) event.bytes = bytes;
    if (encodedLength !== undefined) event.encodedLength = encodedLength;
    if (textLength !== undefined) event.textLength = textLength;
    if (input.stage === "HANDOFF_DISPOSITION") {
      if (input.phase === "poll" || input.phase === "onwake_entry" || input.phase === "early_return" || input.phase === "preblob") event.phase = input.phase;
      const disposition = safeHandoffDisposition(input.disposition);
      const outcome = safeHandoffDisposition(input.outcome);
      if (disposition !== undefined) event.disposition = disposition;
      if (outcome !== undefined) event.outcome = outcome;
      copyNativeStateFields(event, input);
    }
    // Pre-gate native state rides on the existing CLIP_POLL_MISSING event only (no extra event per poll).
    if (input.stage === "CLIP_POLL_MISSING") {
      copyNativeStateFields(event, input);
      if (input.nativeHandoffType !== undefined) event.nativeHandoffType = safeValueType(input.nativeHandoffType);
    }
    events.push(event);
    if (events.length > VOICE_DIAGNOSTIC_LIMIT) events = events.slice(-VOICE_DIAGNOSTIC_LIMIT);
    publish();
    maybeToast(event);
    return event;
  } catch {
    return null;
  }
}

/** Native timestamps use Android elapsedRealtime; align their clock to this WebView at first receipt. */
export function ingestNativeVoiceDiagnostic(payload: Record<string, unknown>): void {
  try {
    if (!isStage(payload.stage) || !isStatus(payload.status)) return;
    const nativeMs = safeNumber(payload.monotonicMs);
    const receiverMs = monotonicNow();
    if (nativeMs !== undefined && nativeClockOffset === null) nativeClockOffset = receiverMs - nativeMs;
    const aligned = nativeMs === undefined ? receiverMs : Math.max(0, nativeMs + (nativeClockOffset ?? 0));
    // Preserve monotonic ordering and execution timestamp alignment without accepting arbitrary keys.
    const event: VoiceDiagnosticEvent = {
      id: nextId++,
      monotonicMs: Math.max(aligned, lastMonotonic + 0.001),
      source: "NATIVE",
      turnId: safeTurnId(payload.turnId),
      stage: payload.stage,
      status: payload.status,
      reasonCode: safeReason(payload.reasonCode),
    };
    lastMonotonic = event.monotonicMs;
    for (const key of ["durationMs", "bytes", "encodedLength", "textLength", "count"] as const) {
      const value = safeNumber(payload[key]);
      if (value !== undefined) event[key] = value;
    }
    events.push(event);
    if (events.length > VOICE_DIAGNOSTIC_LIMIT) events = events.slice(-VOICE_DIAGNOSTIC_LIMIT);
    publish();
    maybeToast(event);
  } catch {
    // Native event parsing is diagnostics-only and fail-open.
  }
}

function isStage(value: unknown): value is VoiceDiagnosticStage {
  return typeof value === "string" && STAGES.has(value as VoiceDiagnosticStage);
}
function isStatus(value: unknown): value is VoiceDiagnosticStatus {
  return value === "success" || value === "empty" || value === "error" || value === "timeout" || value === "skipped";
}
const STAGES = new Set<VoiceDiagnosticStage>([
  "LISTEN_START", "LISTEN_READY", "WAKE_DETECTED", "CAPTURE_START", "CAPTURE_END", "PREROLL_READY",
  "CLIP_POLL_ATTACHED", "CLIP_POLL_MISSING", "CLIP_POLL_RESULT", "CLIP_BLOB_OK", "CLIP_BLOB_ERROR", "CLIP_RECEIPT_ACK_OK", "CLIP_RECEIPT_ACK_ERROR",
  "STT_START", "STT_SUCCESS", "STT_EMPTY", "STT_ERROR", "STT_TIMEOUT", "COMMAND_DISPATCH_START",
  "COMMAND_DISPATCH_SUCCESS", "COMMAND_DISPATCH_ERROR", "TURN_COMPLETE_SENT", "TURN_COMPLETE_ACK_OK",
  "TURN_COMPLETE_ACK_ERROR", "WATCHDOG_FIRED", "REARM_REQUESTED", "REARM_EXECUTED", "REARM_SKIPPED", "REARM_ERROR",
  "HANDOFF_DISPOSITION", "LATENCY_MARK",
  "CAPTURE_REQUESTED", "AUDIORECORD_CREATE_START", "AUDIORECORD_CREATE_END", "AUDIORECORD_INITIALIZED", "AUDIORECORD_INIT_ERROR", "START_RECORDING_START", "START_RECORDING_END", "FIRST_PCM_FRAME", "SPEECH_STARTED", "LAST_SPEECH", "STOP_REQUESTED", "READER_STOPPED", "WAV_READY", "CAPTURE_CANCELLED", "CAPTURE_ERROR",
  "CAPTURE_LEASE_ACQUIRE", "CAPTURE_LEASE_RELEASE",
  "FOLLOW_UP_REQUESTED", "FOLLOW_UP_READY", "FOLLOW_UP_FIRST_PCM_FRAME", "FOLLOW_UP_RESULT", "WAKE_STANDBY_RESTORED",
]);

function maybeToast(event: VoiceDiagnosticEvent): void {
  const fail = event.status === "error" || event.status === "timeout";
  const major = event.stage === "LISTEN_READY" || event.stage === "CAPTURE_END" ||
    event.stage === "STT_SUCCESS" || event.stage === "STT_EMPTY" || event.stage === "COMMAND_DISPATCH_SUCCESS" ||
    event.stage === "COMMAND_DISPATCH_ERROR" || event.stage === "REARM_EXECUTED";
  if (!fail && !major) return;
  const key = `${event.turnId ?? "none"}:${event.stage}`;
  if (terminalToastKeys.has(key)) return;
  terminalToastKeys.add(key);
  if (terminalToastKeys.size > VOICE_DIAGNOSTIC_LIMIT) terminalToastKeys.clear();
  const seq = event.turnId ? ` seq ${event.turnId}` : "";
  const message = fail
    ? `${event.stage}${seq}: ${event.reasonCode}`
    : event.stage === "LISTEN_READY" ? "Command listening started"
      : event.stage === "CAPTURE_END" ? `Audio captured${seq}`
        : event.stage === "STT_SUCCESS" ? `Transcription complete${seq}`
          : event.stage === "STT_EMPTY" ? `Transcription empty${seq}`
            : event.stage === "COMMAND_DISPATCH_SUCCESS" ? `Command delivered${seq}`
              : event.stage === "COMMAND_DISPATCH_ERROR" ? `Command dropped${seq}`
                : "Microphone ready again";
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("nex:voice-pipeline-toast", { detail: { text: message } }));
    }
  } catch { /* Toast/display failures never escape diagnostics. */ }
}

export function getVoiceDiagnostics(): readonly VoiceDiagnosticEvent[] { return events.slice(); }
export function subscribeVoiceDiagnostics(listener: (events: readonly VoiceDiagnosticEvent[]) => void): () => void {
  try {
    listeners.add(listener);
    const initialResult = listener(events.slice()) as unknown;
    if (initialResult && typeof (initialResult as PromiseLike<unknown>).then === "function") {
      void Promise.resolve(initialResult).catch(() => {});
    }
  } catch { /* viewer is optional */ }
  return () => { try { listeners.delete(listener); } catch { /* best effort */ } };
}
export function clearVoiceDiagnostics(): void {
  try { events = []; terminalToastKeys.clear(); publish(); } catch { /* best effort */ }
}

export function summarizeLatestTurn(source: readonly VoiceDiagnosticEvent[] = events) {
  const turnId = [...source].reverse().find((event) => event.turnId)?.turnId ?? null;
  const timeline = turnId ? source.filter((event) => event.turnId === turnId) : source.slice(-1);
  const successes = timeline.filter((event) => event.status === "success");
  const failures = timeline.filter((event) => event.status === "error" || event.status === "timeout");
  return {
    turnId,
    timeline,
    lastSuccessfulStage: successes.at(-1)?.stage ?? null,
    firstFailed: failures[0] ?? null,
    rearmState: [...timeline].reverse().find((event) => event.stage.startsWith("REARM_")) ?? null,
  };
}

export function formatSanitizedVoiceLog(source: readonly VoiceDiagnosticEvent[] = events): string {
  return source.map((event) => [
    event.monotonicMs.toFixed(1), event.turnId ?? "-", event.source, event.stage, event.status,
    event.mark ? `mark=${event.mark}` : "",
    event.durationMs === undefined ? "" : `durationMs=${event.durationMs}`,
    event.bytes === undefined ? "" : `bytes=${event.bytes}`,
    event.encodedLength === undefined ? "" : `encodedLength=${event.encodedLength}`,
    event.textLength === undefined ? "" : `textLength=${event.textLength}`,
    event.phase ? `phase=${event.phase}` : "",
    event.disposition ? `disposition=${event.disposition}` : "",
    event.outcome ? `outcome=${event.outcome}` : "",
    event.seq === undefined ? "" : `seq=${event.seq}`,
    event.pending === undefined ? "" : `pending=${event.pending}`,
    event.nativeHandoff === undefined ? "" : `nativeHandoff=${event.nativeHandoff}`,
    event.speech === undefined ? "" : `speech=${event.speech}`,
    event.listening === undefined ? "" : `listening=${event.listening}`,
    event.pausedForSpeech === undefined ? "" : `pausedForSpeech=${event.pausedForSpeech}`,
    event.stoppedByUser === undefined ? "" : `stoppedByUser=${event.stoppedByUser}`,
    event.listenerOn === undefined ? "" : `listenerOn=${event.listenerOn}`,
    event.handling === undefined ? "" : `handling=${event.handling}`,
    event.lastSeq === undefined ? "" : `lastSeq=${event.lastSeq}`,
    event.pendingHandledSeq === undefined ? "" : `pendingHandledSeq=${event.pendingHandledSeq}`,
    event.waitingForClipSeq === undefined ? "" : `waitingForClipSeq=${event.waitingForClipSeq ?? "none"}`,
    event.hasAttachedClip === undefined ? "" : `hasAttachedClip=${event.hasAttachedClip}`,
    `reason=${event.reasonCode}`,
    ...preGateTokens(event),
  ].filter(Boolean).join(" ")).join("\n");
}

/** Pre-gate CLIP_POLL_MISSING state: print explicit absent/type markers so absence is never shown as false. */
function preGateTokens(event: VoiceDiagnosticEvent): string[] {
  if (event.nativeHandoffType === undefined) return [];
  const absent = (["pending", "nativeHandoff", "speech", "listening", "pausedForSpeech", "stoppedByUser"] as const)
    .filter((key) => event[key] === undefined)
    .map((key) => `${key}=absent`);
  return [...absent, `nativeHandoffType=${event.nativeHandoffType}`];
}

/** Test-only reset helper also documents that the store is process-local, not persistent. */
export function resetVoiceDiagnosticsForTests(): void {
  events = [];
  terminalToastKeys.clear();
  nativeClockOffset = null;
  nextId = 1;
  lastMonotonic = 0;
}
