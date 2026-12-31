import { afterEach, describe, expect, it, vi } from "vitest";
import { beginLatencyTrace, finishLatencyTrace, LATENCY_POINTS, markLatency, resetLatencyTraceForTests } from "./latencyTrace";

describe("privacy-safe latency trace", () => {
  afterEach(() => { resetLatencyTraceForTests(); vi.restoreAllMocks(); });

  it("records monotonic per-turn timestamps/deltas once and lists unavailable internal stages", () => {
    beginLatencyTrace(100);
    markLatency("mic_open", 120);
    markLatency("mic_open", 125);
    markLatency("stt_req", 240);
    const trace = finishLatencyTrace(false)!;
    expect(trace.samples).toEqual([
      { point: "mic_open", at: 120, deltaMs: 20 },
      { point: "stt_req", at: 240, deltaMs: 140 },
    ]);
    expect(trace.unavailable).toContain("dac_first_write");
    // 14 + user_commit (NEX-M5-01) + llm_done, playback_end (NEX-M6-01). Dispatch end stays on the
    // existing COMMAND_DISPATCH_SUCCESS diagnostic: it covers the whole turn, not the per-turn trace.
    expect(LATENCY_POINTS).toHaveLength(17);
    expect(LATENCY_POINTS).toEqual(expect.arrayContaining(["llm_done", "playback_end"]));
    expect(finishLatencyTrace(false)).toBeNull();
  });

  it("logs stage metadata only and never accepts conversational payloads", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    beginLatencyTrace(0);
    markLatency("llm_first_delta", 9);
    finishLatencyTrace();
    const serialized = String(log.mock.calls[0]?.[1]);
    expect(serialized).toContain("llm_first_delta");
    expect(serialized).not.toMatch(/hello|transcript|audio|api.?key/i);
  });
});
