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

let nextTurn = 0;
let active: { turn: number; startedAt: number; samples: LatencySample[]; seen: Set<LatencyPoint> } | null = null;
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
  active.samples.push({ point, at, deltaMs: Math.max(0, at - active.startedAt) });
}

export function finishLatencyTrace(log = true): LatencySnapshot | null {
  if (!active) return null;
  const current = active;
  active = null;
  const snapshot: LatencySnapshot = {
    turn: current.turn,
    startedAt: current.startedAt,
    samples: [...current.samples],
    unavailable: LATENCY_POINTS.filter((point) => !current.seen.has(point)),
  };
  if (log) console.info("[NEX: latency]", JSON.stringify(snapshot));
  return snapshot;
}

export function resetLatencyTraceForTests(): void {
  active = null;
  nextTurn = 0;
}
