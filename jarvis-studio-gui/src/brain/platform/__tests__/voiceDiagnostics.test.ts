import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearVoiceDiagnostics,
  formatSanitizedVoiceLog,
  getVoiceDiagnostics,
  recordVoiceDiagnostic,
  resetVoiceDiagnosticsForTests,
  subscribeVoiceDiagnostics,
  summarizeLatestTurn,
  VOICE_DIAGNOSTIC_LIMIT,
} from "../voiceDiagnostics";

describe("voice pipeline diagnostics", () => {
  beforeEach(() => { resetVoiceDiagnosticsForTests(); vi.restoreAllMocks(); });

  it("keeps an ordered, bounded, allow-listed timeline", () => {
    recordVoiceDiagnostic({ source: "NATIVE", turnId: 7, stage: "WAKE_DETECTED", status: "success" });
    recordVoiceDiagnostic({ source: "JS", turnId: 7, stage: "STT_SUCCESS", status: "success", textLength: 18 });
    recordVoiceDiagnostic({ source: "JS", turnId: 7, stage: "COMMAND_DISPATCH_ERROR", status: "error", reasonCode: "command_delivery_rejected" });
    const summary = summarizeLatestTurn();
    expect(summary.timeline.map(({ stage }) => stage)).toEqual(["WAKE_DETECTED", "STT_SUCCESS", "COMMAND_DISPATCH_ERROR"]);
    expect(summary.lastSuccessfulStage).toBe("STT_SUCCESS");
    expect(summary.firstFailed?.reasonCode).toBe("command_delivery_rejected");
    expect(summary.firstFailed?.monotonicMs).toBeGreaterThan(summary.timeline[1].monotonicMs);
    expect(formatSanitizedVoiceLog()).not.toMatch(/secret|transcript|provider response/i);

    for (let i = 0; i < VOICE_DIAGNOSTIC_LIMIT + 10; i++) {
      recordVoiceDiagnostic({ source: "JS", stage: "CLIP_POLL_RESULT", status: "success" });
    }
    expect(getVoiceDiagnostics()).toHaveLength(VOICE_DIAGNOSTIC_LIMIT);
  });

  it("drops arbitrary sensitive payloads and normalizes unknown reasons", () => {
    recordVoiceDiagnostic({
      source: "JS", stage: "STT_SUCCESS", status: "success", reasonCode: "Bearer very-secret-token",
      transcript: "private words", base64: "audio bytes", providerResponse: { token: "secret" },
    });
    const serialized = JSON.stringify(getVoiceDiagnostics());
    expect(serialized).not.toContain("private words");
    expect(serialized).not.toContain("audio bytes");
    expect(serialized).not.toContain("secret");
    expect(getVoiceDiagnostics()[0].reasonCode).toBe("unknown");
  });

  it("fails open when viewer callbacks throw and clear removes in-memory entries", () => {
    const stop = (awaitSubscribeThrow());
    expect(() => recordVoiceDiagnostic({ source: "JS", stage: "REARM_ERROR", status: "error" })).not.toThrow();
    stop();
    clearVoiceDiagnostics();
    expect(getVoiceDiagnostics()).toEqual([]);
  });
});

function awaitSubscribeThrow() {
  // Keep the test independent of DOM/Toast rendering.
  return subscribeVoiceDiagnostics(() => { throw new Error("viewer failed"); });
}
