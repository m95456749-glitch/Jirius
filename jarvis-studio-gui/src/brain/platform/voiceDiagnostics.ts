export type VoiceDiagnosticSource = "NATIVE" | "JS";
export type VoiceDiagnosticStatus = "success" | "empty" | "error" | "timeout" | "skipped";

export type VoiceDiagnosticStage =
  | "LISTEN_START" | "LISTEN_READY" | "WAKE_DETECTED" | "CAPTURE_START" | "CAPTURE_END"
  | "PREROLL_READY" | "CLIP_POLL_ATTACHED" | "CLIP_POLL_MISSING" | "CLIP_POLL_RESULT" | "CLIP_BLOB_OK" | "CLIP_BLOB_ERROR"
  | "CLIP_RECEIPT_ACK_OK" | "CLIP_RECEIPT_ACK_ERROR" | "STT_START" | "STT_SUCCESS"
  | "STT_EMPTY" | "STT_ERROR" | "STT_TIMEOUT" | "COMMAND_DISPATCH_START"
  | "COMMAND_DISPATCH_SUCCESS" | "COMMAND_DISPATCH_ERROR" | "TURN_COMPLETE_SENT"
  | "TURN_COMPLETE_ACK_OK" | "TURN_COMPLETE_ACK_ERROR" | "WATCHDOG_FIRED"
  | "REARM_REQUESTED" | "REARM_EXECUTED" | "REARM_SKIPPED" | "REARM_ERROR";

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
  // Callers may have richer objects; the store deliberately ignores unknown fields.
  [untrustedField: string]: unknown;
}

export const VOICE_DIAGNOSTIC_LIMIT = 300;
const ALLOWED_REASONS = new Set([
  "none", "unknown", "clip_missing", "invalid_wav", "blob_create_failed", "receipt_rejected",
  "receipt_transport", "stt_empty", "stt_timeout", "stt_provider_error", "wake_phrase_missing",
  "command_empty", "command_delivery_rejected", "listener_stopped", "turn_ack_rejected",
  "turn_ack_transport", "capture_failed", "foreground_start_failed", "permission_denied",
  "watchdog_timeout", "lease_active", "audio_lifecycle_fence", "microphone_busy", "rearm_error",
  "cancelled", "noise_filtered", "rearm_guard", "state_changed",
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
    const durationMs = safeNumber(input.durationMs);
    const bytes = safeNumber(input.bytes);
    const encodedLength = safeNumber(input.encodedLength);
    const textLength = safeNumber(input.textLength);
    if (durationMs !== undefined) event.durationMs = durationMs;
    if (bytes !== undefined) event.bytes = bytes;
    if (encodedLength !== undefined) event.encodedLength = encodedLength;
    if (textLength !== undefined) event.textLength = textLength;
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
    for (const key of ["durationMs", "bytes", "encodedLength", "textLength"] as const) {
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
    event.durationMs === undefined ? "" : `durationMs=${event.durationMs}`,
    event.bytes === undefined ? "" : `bytes=${event.bytes}`,
    event.encodedLength === undefined ? "" : `encodedLength=${event.encodedLength}`,
    event.textLength === undefined ? "" : `textLength=${event.textLength}`,
    `reason=${event.reasonCode}`,
  ].filter(Boolean).join(" ")).join("\n");
}

/** Test-only reset helper also documents that the store is process-local, not persistent. */
export function resetVoiceDiagnosticsForTests(): void {
  events = [];
  terminalToastKeys.clear();
  nativeClockOffset = null;
  nextId = 1;
  lastMonotonic = 0;
}
