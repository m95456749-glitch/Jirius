import { beforeEach, describe, expect, it } from "vitest";
import { getVoiceDiagnostics, ingestNativeVoiceDiagnostic, resetVoiceDiagnosticsForTests } from "../voiceDiagnostics";

/**
 * NEX-M7-05 step 4: follow-up lifecycle events from native. FOLLOW_UP_READY is the first PCM read
 * after RECORDSTATE_RECORDING, never a playback or ACK event. Each event is a fixed stage with a
 * fixed reason; nothing here carries text or audio.
 */
describe("follow-up lifecycle events reach the timeline", () => {
  beforeEach(() => resetVoiceDiagnosticsForTests());

  it("accepts the follow-up stages, and their fixed results", () => {
    const base = { source: "NATIVE" as const, turnId: "att-f1", monotonicMs: 1 };
    ingestNativeVoiceDiagnostic({ ...base, stage: "FOLLOW_UP_REQUESTED", status: "success" });
    ingestNativeVoiceDiagnostic({ ...base, stage: "FOLLOW_UP_READY", status: "success", monotonicMs: 2 });
    ingestNativeVoiceDiagnostic({ ...base, stage: "FOLLOW_UP_FIRST_PCM_FRAME", status: "success", monotonicMs: 3 });
    ingestNativeVoiceDiagnostic({ ...base, stage: "FOLLOW_UP_RESULT", status: "success", reasonCode: "captured", monotonicMs: 4 });
    ingestNativeVoiceDiagnostic({ ...base, stage: "WAKE_STANDBY_RESTORED", status: "success", monotonicMs: 5 });
    const stages = getVoiceDiagnostics().map((event) => event.stage);
    expect(stages).toEqual(["FOLLOW_UP_REQUESTED", "FOLLOW_UP_READY", "FOLLOW_UP_FIRST_PCM_FRAME", "FOLLOW_UP_RESULT", "WAKE_STANDBY_RESTORED"]);
    expect(getVoiceDiagnostics()[3].reasonCode).toBe("captured");
  });

  it("keeps idle and cancelled results as fixed reasons and drops free text", () => {
    ingestNativeVoiceDiagnostic({ source: "NATIVE", turnId: "att-f2", stage: "FOLLOW_UP_RESULT", status: "empty", reasonCode: "idle", monotonicMs: 1 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", turnId: "att-f2", stage: "FOLLOW_UP_RESULT", status: "skipped", reasonCode: "cancelled", monotonicMs: 2 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", turnId: "att-f2", stage: "FOLLOW_UP_RESULT", status: "error", reasonCode: "user said hello", monotonicMs: 3 });
    const [idle, cancelled, odd] = getVoiceDiagnostics();
    expect(idle.reasonCode).toBe("idle");
    expect(cancelled.reasonCode).toBe("cancelled");
    expect(odd.reasonCode).toBe("unknown");
  });
});
