import type { LatencyPoint, LatencySnapshot, LatencyFinishMeta } from "./latencyTrace";
import { getVoiceDiagnostics, type VoiceDiagnosticEvent } from "./voiceDiagnostics";
import { getWordLossCounters } from "./wordLossCounters";

/** Build identity injected by vite.config.js from GITHUB_SHA / package.json. null when not injected (local). */
declare const __NEX_BUILD_SHA__: string | undefined;
declare const __NEX_APP_VERSION__: string | undefined;
const NATIVE_CAPTURE_STAGES = new Set(["CAPTURE_REQUESTED","AUDIORECORD_CREATE_START","AUDIORECORD_CREATE_END","AUDIORECORD_INITIALIZED","AUDIORECORD_INIT_ERROR","START_RECORDING_START","START_RECORDING_END","FIRST_PCM_FRAME","SPEECH_STARTED","LAST_SPEECH","STOP_REQUESTED","READER_STOPPED","WAV_READY","CAPTURE_CANCELLED","CAPTURE_ERROR"]);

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

/** Native capture attempts grouped by attemptId. Native time is receipt-aligned (approximate); no cross-layer durations. */
export function captureAttemptsExport(events: readonly VoiceDiagnosticEvent[] = getVoiceDiagnostics()) {
  const attempts = new Map<string, { attemptId: string; stages: Array<{ stage: string; status: string; reason: string; durationMs: number | null; bytes: number | null }> }>();
  for (const e of events) {
    if (e.source !== "NATIVE" || !NATIVE_CAPTURE_STAGES.has(e.stage) || !e.turnId) continue;
    const entry = attempts.get(e.turnId) ?? { attemptId: e.turnId, stages: [] };
    if (entry.stages.length < 64) entry.stages.push({ stage: e.stage, status: e.status, reason: e.reasonCode, durationMs: e.durationMs ?? null, bytes: e.bytes ?? null });
    attempts.set(e.turnId, entry);
  }
  return [...attempts.values()].slice(-TIMELINE_TURN_LIMIT);
}

/** Links the latest COMMAND_DISPATCH_SUCCESS to its latency turn. Null with a reason when it is not linked. */
function latestDispatchLink(events: readonly VoiceDiagnosticEvent[]): { turn: number | null; reason: string } {
  const last = [...events].reverse().find((event) => event.stage === "COMMAND_DISPATCH_SUCCESS");
  if (!last) return { turn: null, reason: "no_dispatch_success" };
  if (last.reasonCode === "none" && last.turnId !== null && /^[0-9]+$/.test(last.turnId)) {
    return { turn: Number(last.turnId), reason: "linked_to_latency_turn" };
  }
  return { turn: null, reason: last.reasonCode === "no_latency_turn" ? "no_latency_turn" : "not_linked" };
}

export function turnTimelineExport() {
  const dispatchLink = latestDispatchLink(getVoiceDiagnostics());
  const turns = summaries.slice(-TIMELINE_TURN_LIMIT);
  const sha = typeof __NEX_BUILD_SHA__ === "string" && __NEX_BUILD_SHA__ ? __NEX_BUILD_SHA__ : null;
  const version = typeof __NEX_APP_VERSION__ === "string" && __NEX_APP_VERSION__ ? __NEX_APP_VERSION__ : null;
  return {
    schema: "nex.turn_timeline.v2",
    build_sha: sha,
    build_sha_reason: sha ? "injected_from_GITHUB_SHA" : "local_build_not_injected",
    app_version_name: version,
    app_version_code: null,
    app_version_code_reason: "not_injected_into_js_bundle",
    clock: { js: "performance.now", native: "elapsedRealtime_receipt_aligned", cross_layer_durations: "not_emitted" },
    native_capture_attempts: captureAttemptsExport(),
    word_loss_counters: getWordLossCounters(),
    dispatch_success_linked_to_turn: dispatchLink.turn,
    dispatch_success_reason: dispatchLink.reason,
    contains_transcripts: false,
    contains_audio: false,
    limits: { turns: TIMELINE_TURN_LIMIT, bytes: TIMELINE_BYTE_CAP },
    turns,
  };
}

export function formatTurnTimelineText(): string {
  const exported = turnTimelineExport();
  const lines = [`turn timeline ${exported.schema} build_sha=${exported.build_sha ?? "null"} (${exported.build_sha_reason}) app=${exported.app_version_name ?? "null"} versionCode=null`];
  for (const turn of exported.turns) {
    lines.push(`turn=${turn.turnId} source=${turn.source} outcome=${turn.outcome}${turn.errorCode ? ` error_code=${turn.errorCode}` : ""} duration_ms=${turn.durationMs ?? "null"}`);
    for (const i of turn.intervals) {
      lines.push(i.ms === null ? `  ${i.name}=null (${i.reason})` : `  ${i.name}=${i.ms}ms [${i.precision}]`);
    }
  }
  return lines.join("\n");
}

export function resetTurnTimelineForTests(): void { summaries = []; }
