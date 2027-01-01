import { recordVoiceDiagnostic } from "./voiceDiagnostics";
import { appendTurnSummary, type TurnOutcome } from "./turnTimeline";

export const LATENCY_POINTS = [
  "mic_open", "vad_first_voice", "vad_endpoint", "stop_complete", "stt_req", "stt_resp",
  "llm_req", "llm_first_delta", "buffer_first_emit", "tts_connect", "tts_first_frame",
  "tts_turn_end", "decode_enqueue", "dac_first_write", "user_commit", "llm_done", "playback_end",
] as const;
export type LatencyPoint = (typeof LATENCY_POINTS)[number];
export interface LatencySample { point: LatencyPoint; at: number; deltaMs: number }
export interface LatencySnapshot {
  turn: number;
  startedAt: number;
  samples: LatencySample[];
  unavailable: LatencyPoint[];
}
export interface LatencyFinishMeta { outcome?: TurnOutcome; errorCode?: string; source?: "wake" | "follow_up" | "manual" }

let nextTurn = 0;
let active: { turn: number; startedAt: number; samples: LatencySample[]; seen: Set<LatencyPoint>; source?: string } | null = null;
const clock = () => globalThis.performance?.now?.() ?? Date.now();

/** Volatile, per-turn, no transcript/audio/config data. Nothing is persisted. */
export function beginLatencyTrace(at = clock()): number {
  const turn = ++nextTurn;
  active = { turn, startedAt: at, samples: [], seen: new Set() };
  return turn;
}

export function markLatency(point: LatencyPoint, at = clock()): void {
  if (!active || active.seen.has(point) || !Number.isFinite(at)) return;
  active.seen.add(point);
  const deltaMs = Math.max(0, at - active.startedAt);
  active.samples.push({ point, at, deltaMs });
  // Mirror into the existing bounded sink: one event per mark, never per frame. Never throws into the voice path.
  try {
    recordVoiceDiagnostic({ source: "JS", turnId: String(active.turn), stage: "LATENCY_MARK", status: "success", mark: point, durationMs: deltaMs });
  } catch { /* diagnostics cannot affect capture */ }
}

/** The latency turn that is open right now, or null. Read-only; used to link dispatch events. */
export function currentLatencyTurn(): number | null {
  return active?.turn ?? null;
}

export function finishLatencyTrace(log = true, meta: LatencyFinishMeta = {}): LatencySnapshot | null {
  if (!active) return null;
  const current = active;
  active = null;
  const snapshot: LatencySnapshot = {
    turn: current.turn,
    startedAt: current.startedAt,
    samples: [...current.samples],
    unavailable: LATENCY_POINTS.filter((point) => !current.seen.has(point)),
  };
  try { appendTurnSummary(snapshot, meta); } catch { /* summary is best effort */ }
  if (log) console.info("[NEX: latency]", JSON.stringify(snapshot));
  return snapshot;
}

export function resetLatencyTraceForTests(): void {
  active = null;
  nextTurn = 0;
}
