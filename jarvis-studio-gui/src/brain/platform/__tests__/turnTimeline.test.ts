import { afterEach, describe, expect, it } from "vitest";
import { beginLatencyTrace, finishLatencyTrace, markLatency, resetLatencyTraceForTests } from "../latencyTrace";
import { getVoiceDiagnostics, recordVoiceDiagnostic, resetVoiceDiagnosticsForTests } from "../voiceDiagnostics";
import { countWordLoss, resetWordLossCounters } from "../wordLossCounters";
import {
  formatTurnTimelineText, resetTurnTimelineForTests, TIMELINE_BYTE_CAP, TIMELINE_TURN_LIMIT, turnTimelineExport,
} from "../turnTimeline";

afterEach(() => {
  resetLatencyTraceForTests();
  resetVoiceDiagnosticsForTests();
  resetTurnTimelineForTests();
});

function fullTurn(start = 0, meta?: Parameters<typeof finishLatencyTrace>[1]) {
  const id = beginLatencyTrace(start);
  markLatency("stt_req", start + 20);
  markLatency("stt_resp", start + 100);
  markLatency("user_commit", start + 130);
  markLatency("llm_req", start + 140);
  markLatency("llm_first_delta", start + 300);
  markLatency("llm_done", start + 900);
  markLatency("tts_connect", start + 910);
  markLatency("tts_first_frame", start + 1000);
  markLatency("dac_first_write", start + 1050);
  markLatency("playback_end", start + 4000);
  finishLatencyTrace(false, meta);
  return id;
}

function turnOf(id: number) {
  return turnTimelineExport().turns.find((t) => t.turnId === String(id))!;
}
function ms(turn: ReturnType<typeof turnOf>, name: string) {
  return turn.intervals.find((i) => i.name === name)!;
}

describe("NEX-M7-02 turn timeline", () => {
  it("mirrors latency marks into the existing diagnostic sink with trace-relative offsets", () => {
    const id = beginLatencyTrace(0);
    markLatency("stt_resp", 100);
    finishLatencyTrace(false);
    const marks = getVoiceDiagnostics().filter((e) => e.stage === "LATENCY_MARK");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ turnId: String(id), mark: "stt_resp", durationMs: 100, source: "JS" });
  });

  it("success turn: measured JS intervals, playback labelled approximate, no transcript fields", () => {
    const id = fullTurn(0, { outcome: "success", source: "manual" });
    const turn = turnOf(id);
    expect(turn.outcome).toBe("success");
    expect(turn.source).toBe("manual");
    expect(ms(turn, "stt_result_to_user_bubble")).toMatchObject({ ms: 30, precision: "measured" });
    expect(ms(turn, "llm_request_to_done")).toMatchObject({ ms: 760, precision: "measured" });
    expect(ms(turn, "tts_request_to_first_frame")).toMatchObject({ ms: 90, precision: "measured" });
    expect(ms(turn, "playback_duration")).toMatchObject({ ms: 2950, precision: "approximate" });
  });

  it("STT error turn: outcome and error code are recorded, missing STT tail is null with its reason", () => {
    const id = beginLatencyTrace(0);
    markLatency("stt_req", 20);
    finishLatencyTrace(false, { outcome: "stt_error", errorCode: "stt_provider_error" });
    const turn = turnOf(id);
    expect(turn.outcome).toBe("stt_error");
    expect(turn.errorCode).toBe("stt_provider_error");
    expect(ms(turn, "stt_request_to_result")).toEqual({ name: "stt_request_to_result", ms: null, precision: "null", reason: "missing:stt_resp" });
  });

  it("TTS error and cancel turns record their outcome; unknown error codes are dropped", () => {
    const tts = beginLatencyTrace(0);
    markLatency("llm_done", 500);
    finishLatencyTrace(false, { outcome: "tts_error", errorCode: "Bearer sk-secret" });
    const cancel = beginLatencyTrace(1000);
    markLatency("stt_req", 1010);
    finishLatencyTrace(false, { outcome: "cancelled", errorCode: "cancelled" });
    expect(turnOf(tts)).toMatchObject({ outcome: "tts_error", errorCode: null });
    expect(turnOf(cancel)).toMatchObject({ outcome: "cancelled", errorCode: "cancelled" });
    expect(JSON.stringify(turnTimelineExport())).not.toContain("sk-secret");
  });

  it("follow-up idle turn: playback and follow-up READY are null with named reasons, never zero", () => {
    const id = fullTurn(0, { outcome: "follow_up_idle", source: "follow_up" });
    const turn = turnOf(id);
    expect(turn.outcome).toBe("follow_up_idle");
    expect(ms(turn, "playback_end_to_follow_up_ready")).toEqual({ name: "playback_end_to_follow_up_ready", ms: null, precision: "null", reason: "follow_up_ready_not_instrumented" });
    expect(ms(turn, "wake_to_ready")).toMatchObject({ ms: null, precision: "null" });
  });

  it("returns null with a reason for a missing mark, never zero or an invented time", () => {
    const id = beginLatencyTrace(0);
    markLatency("stt_resp", 100);
    markLatency("user_commit", 130);
    finishLatencyTrace(false);
    const llm = ms(turnOf(id), "llm_request_to_done");
    expect(llm.ms).toBeNull();
    expect(llm.reason).toBe("missing:llm_req");
    expect(turnOf(id).outcome).toBe("incomplete");
  });

  it("keeps only the last 20 turns", () => {
    const ids: number[] = [];
    for (let i = 0; i < TIMELINE_TURN_LIMIT + 5; i++) ids.push(fullTurn(i * 10_000));
    const turns = turnTimelineExport().turns;
    expect(turns).toHaveLength(TIMELINE_TURN_LIMIT);
    expect(turns.map((t) => t.turnId)).toEqual(ids.slice(5).map(String));
  });

  it("stays under the byte cap even with 20 turns of long diagnostic input", () => {
    for (let i = 0; i < TIMELINE_TURN_LIMIT; i++) fullTurn(i * 10_000, { outcome: "error", errorCode: "a".repeat(40) });
    expect(JSON.stringify(turnTimelineExport()).length).toBeLessThanOrEqual(TIMELINE_BYTE_CAP);
  });

  it("never exports text: unknown fields and free-form marks are dropped", () => {
    beginLatencyTrace(0);
    markLatency("stt_resp", 10);
    finishLatencyTrace(false);
    const json = JSON.stringify([getVoiceDiagnostics(), turnTimelineExport()]);
    expect(json).not.toMatch(/"(text|transcript|raw_audio|base64|audio)":/i);
    expect(turnTimelineExport()).toMatchObject({ contains_transcripts: false, contains_audio: false, build_sha: null });
  });

  it("text summary carries the same numbers as the JSON export", () => {
    fullTurn(0);
    const text = formatTurnTimelineText();
    expect(text).toContain("llm_request_to_done=760ms [measured]");
    expect(text).toContain("wake_to_ready=null (native_not_instrumented_on_js_path)");
  });

  it("instrumentation does not change order or values seen by the voice path", () => {
    const seen: string[] = [];
    const id = beginLatencyTrace(0);
    for (const [p, at] of [["stt_req", 5], ["stt_resp", 9], ["llm_req", 12]] as const) {
      markLatency(p, at);
      seen.push(p);
    }
    const snap = finishLatencyTrace(false);
    expect(seen).toEqual(["stt_req", "stt_resp", "llm_req"]);
    expect(snap?.samples.map((s) => [s.point, s.deltaMs])).toEqual([["stt_req", 5], ["stt_resp", 9], ["llm_req", 12]]);
    expect(snap?.turn).toBe(id);
  });
});

import { ingestNativeVoiceDiagnostic } from "../voiceDiagnostics";
import { captureAttemptsExport } from "../turnTimeline";

describe("NEX-M7-04 native capture events in the timeline", () => {
  it("accepts native capture stages from the bridge and groups them by capture attempt", () => {
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_REQUESTED", status: "success", turnId: "att-1", monotonicMs: 10 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "WAV_READY", status: "success", turnId: "att-1", monotonicMs: 20, bytes: 4096, durationMs: 800 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "START_RECORDING_END", status: "error", reasonCode: "start_recording_failed", turnId: "att-2", monotonicMs: 30 });
    const attempts = captureAttemptsExport();
    const one = attempts.find((a) => a.attemptId === "att-1")!;
    expect(one.stages.map((s) => s.stage)).toEqual(["CAPTURE_REQUESTED", "WAV_READY"]);
    expect(one.stages[1]).toMatchObject({ bytes: 4096, durationMs: 800 });
    expect(attempts.find((a) => a.attemptId === "att-2")!.stages[0]).toMatchObject({ status: "error", reason: "start_recording_failed" });
  });

  it("drops unknown native stages and free-text reasons instead of storing them", () => {
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "TRANSCRIPT_TEXT", status: "success", turnId: "att-3", monotonicMs: 40 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_ERROR", status: "error", reasonCode: "user said hello", turnId: "att-3", monotonicMs: 41 });
    const att = captureAttemptsExport().find((a) => a.attemptId === "att-3")!;
    expect(att.stages.map((s) => s.stage)).toEqual(["CAPTURE_ERROR"]);
    expect(att.stages[0].reason).toBe("unknown");
  });

  it("exports word-loss counters as content-free numbers", () => {
    resetWordLossCounters();
    countWordLoss("word_lost_stt_error");
    const exported = turnTimelineExport();
    expect(exported.word_loss_counters).toEqual({ word_lost_stt_error: 1 });
    expect(exported.contains_transcripts).toBe(false);
    resetWordLossCounters();
  });

  it("exports the latest linked dispatch turn id and reports not-linked honestly", () => {
    recordVoiceDiagnostic({ source: "JS", turnId: "7", stage: "COMMAND_DISPATCH_SUCCESS", status: "success", reasonCode: "none" });
    expect(turnTimelineExport().dispatch_success_linked_to_turn).toBe(7);
    expect(turnTimelineExport().dispatch_success_reason).toBe("linked_to_latency_turn");
    recordVoiceDiagnostic({ source: "JS", turnId: null, stage: "COMMAND_DISPATCH_SUCCESS", status: "success", reasonCode: "no_latency_turn" });
    expect(turnTimelineExport().dispatch_success_linked_to_turn).toBeNull();
    expect(turnTimelineExport().dispatch_success_reason).toBe("no_latency_turn");
  });

  it("local build reports build_sha and versionCode as null with reasons; dispatch link is explicitly null", () => {
    const exported = turnTimelineExport();
    expect(exported.build_sha).toBeNull();
    expect(exported.build_sha_reason).toBe("local_build_not_injected");
    expect(exported.app_version_code).toBeNull();
    expect(exported.dispatch_success_linked_to_turn).toBeNull();
    expect(exported.clock.cross_layer_durations).toBe("not_emitted");
  });
});
