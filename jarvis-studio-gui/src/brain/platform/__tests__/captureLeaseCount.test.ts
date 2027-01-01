import { beforeEach, describe, expect, it } from "vitest";
import { getVoiceDiagnostics, ingestNativeVoiceDiagnostic, resetVoiceDiagnosticsForTests } from "../voiceDiagnostics";

/**
 * NEX-M7-05 step 1: capture lease events carry an explicit numeric `count` (outstanding lease
 * requests). The count is its own field; it never reuses encodedLength/bytes.
 */
describe("capture lease diagnostics carry an explicit count", () => {
  beforeEach(() => resetVoiceDiagnosticsForTests());

  it("keeps count on acquire and release, including zero after release", () => {
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_LEASE_ACQUIRE", status: "success", reasonCode: "none", monotonicMs: 10, count: 1 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_LEASE_RELEASE", status: "success", reasonCode: "none", monotonicMs: 20, count: 0 });
    const [acquire, release] = getVoiceDiagnostics();
    expect(acquire).toMatchObject({ stage: "CAPTURE_LEASE_ACQUIRE", count: 1 });
    expect(release).toMatchObject({ stage: "CAPTURE_LEASE_RELEASE", count: 0 });
    expect(acquire.bytes).toBeUndefined();
    expect(acquire.encodedLength).toBeUndefined();
  });

  it("accepts the fixed lease reasons and maps anything else to unknown", () => {
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_LEASE_ACQUIRE", status: "success", reasonCode: "lease_active", monotonicMs: 1, count: 2 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_LEASE_RELEASE", status: "error", reasonCode: "lease_not_held", monotonicMs: 2, count: 0 });
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_LEASE_RELEASE", status: "error", reasonCode: "my free text", monotonicMs: 3, count: 0 });
    const [dup, notHeld, odd] = getVoiceDiagnostics();
    expect(dup.reasonCode).toBe("lease_active");
    expect(notHeld.reasonCode).toBe("lease_not_held");
    expect(odd.reasonCode).toBe("unknown");
  });

  it("drops a count that is not a non-negative finite number", () => {
    ingestNativeVoiceDiagnostic({ source: "NATIVE", stage: "CAPTURE_LEASE_ACQUIRE", status: "success", monotonicMs: 1, count: -3 });
    expect(getVoiceDiagnostics()[0].count).toBeUndefined();
  });
});
