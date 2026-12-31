import type { LatencyPoint, LatencySnapshot, LatencyFinishMeta } from "./latencyTrace";

/**
 * Per-turn timeline for the Diagnostic Build. Pure JS clock (performance.now) only.
 * Native intervals (wake, capture, WAV, follow-up READY) are not instrumented on this
 * path, so they are null with a named reason, never zero and never estimated.
 * Keeps at most TURN_LIMIT summaries and at most BYTE_CAP bytes in export. No text, no audio.
 */
export const TIMELINE_TURN_LIMIT = 20;
export const TIMELINE_BYTE_CAP = 32 * 1024;
export const TURN_OUTCOMES = ["success", "incomplete", "stt_error", "tts_error", "cancelled", "follow_up_idle", "error"] as const;
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];
export type IntervalPrecision = "measured" | "approximate" | "null";

export interface TurnInterval { name: string; ms: number | null; precision: IntervalPrecision; reason: string | null }
export interface TurnSummary {
  turnId: string;
  source: "wake" | "follow_up" | "manual" | "unknown";
  outcome: TurnOutcome;
  errorCode: string | null;
  durationMs: number | null;
  intervals: TurnInterval[];
}

const SAFE_ERROR = /^[a-z_]{1,40}$/;
const NATIVE_NOT_INSTRUMENTED = "native_not_instrumented_on_js_path";

type Pair = [string, LatencyPoint, LatencyPoint, IntervalPrecision];
const JS_PAIRS: Pair[] = [
  ["stt_request_to_result", "stt_req", "stt_resp", "measured"],
  ["stt_result_to_user_bubble", "stt_resp", "user_commit", "measured"],
  ["llm_request_to_first_delta", "llm_req", "llm_first_delta", "measured"],
  ["llm_request_to_done", "llm_req", "llm_done", "measured"],
  ["tts_request_to_first_frame", "tts_connect", "tts_first_frame", "measured"],
  ["first_frame_to_playback_start", "tts_first_frame", "dac_first_write", "approximate"],
  ["playback_duration", "dac_first_write", "playback_end", "approximate"],
];
const NULL_INTERVALS: Array<[string, string]> = [
  ["wake_to_ready", NATIVE_NOT_INSTRUMENTED],
  ["ready_to_first_pcm", NATIVE_NOT_INSTRUMENTED],
  ["first_pcm_to_speech_started", NATIVE_NOT_INSTRUMENTED],
  ["stop_to_wav_ready", "wav_ready_not_instrumented"],
  ["playback_end_to_dispatch_success", "dispatch_not_joined_to_turn"],
  ["playback_end_to_follow_up_ready", "follow_up_ready_not_instrumented"],
  ["code_owned_waiting", "not_evidenced"],
];

function interval(snapshot: LatencySnapshot, name: string, from: LatencyPoint, to: LatencyPoint, precision: IntervalPrecision): TurnInterval {
  const a = snapshot.samples.find((s) => s.point === from);
  const b = snapshot.samples.find((s) => s.point === to);
  if (!a) return { name, ms: null, precision: "null", reason: `missing:${from}` };
  if (!b) return { name, ms: null, precision: "null", reason: `missing:${to}` };
  return { name, ms: Math.round(Math.max(0, b.at - a.at)), precision, reason: null };
}

export function buildTurnSummary(snapshot: LatencySnapshot, meta: LatencyFinishMeta = {}): TurnSummary {
  const intervals: TurnInterval[] = [
    ...JS_PAIRS.map(([name, from, to, precision]) => interval(snapshot, name, from, to, precision)),
    ...NULL_INTERVALS.map(([name, reason]) => ({ name, ms: null, precision: "null" as const, reason })),
  ];
  const hasPlayback = snapshot.samples.some((s) => s.point === "playback_end");
  const outcome: TurnOutcome = meta.outcome ?? (hasPlayback ? "success" : "incomplete");
  const errorCode = meta.errorCode && SAFE_ERROR.test(meta.errorCode) ? meta.errorCode : null;
  return {
    turnId: String(snapshot.turn),
    source: meta.source ?? "unknown",
    outcome: (TURN_OUTCOMES as readonly string[]).includes(outcome) ? outcome : "error",
    errorCode,
    durationMs: snapshot.samples.at(-1)?.deltaMs ?? null,
    intervals,
  };
}

let summaries: TurnSummary[] = [];

export function appendTurnSummary(snapshot: LatencySnapshot, meta: LatencyFinishMeta = {}): void {
  summaries.push(buildTurnSummary(snapshot, meta));
  if (summaries.length > TIMELINE_TURN_LIMIT) summaries = summaries.slice(-TIMELINE_TURN_LIMIT);
  while (summaries.length > 1 && JSON.stringify(summaries).length > TIMELINE_BYTE_CAP) summaries.shift();
}

export function turnTimelineExport() {
  const turns = summaries.slice(-TIMELINE_TURN_LIMIT);
  return {
    schema: "nex.turn_timeline.v1",
    build_sha: null,
    build_sha_reason: "not_injected_into_js_bundle",
    contains_transcripts: false,
    contains_audio: false,
    limits: { turns: TIMELINE_TURN_LIMIT, bytes: TIMELINE_BYTE_CAP },
    turns,
  };
}

export function formatTurnTimelineText(): string {
  const exported = turnTimelineExport();
  const lines = [`turn timeline ${exported.schema} build_sha=null (${exported.build_sha_reason})`];
  for (const turn of exported.turns) {
    lines.push(`turn=${turn.turnId} source=${turn.source} outcome=${turn.outcome}${turn.errorCode ? ` error_code=${turn.errorCode}` : ""} duration_ms=${turn.durationMs ?? "null"}`);
    for (const i of turn.intervals) {
      lines.push(i.ms === null ? `  ${i.name}=null (${i.reason})` : `  ${i.name}=${i.ms}ms [${i.precision}]`);
    }
  }
  return lines.join("\n");
}

export function resetTurnTimelineForTests(): void { summaries = []; }
