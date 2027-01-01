import { beforeEach, describe, expect, it } from "vitest";
import {
  crossLayerDurationMs,
  getClockBridge,
  nativeNsToJsMs,
  recordClockBridgeMarker,
  resetClockBridgeForTests,
} from "../clockBridge";

/**
 * NEX-M7-05 step 2: one bridge marker per capture start. The marker brackets the native reply with
 * performance.now() before and after the invoke, and carries SystemClock.elapsedRealtimeNanos().
 * Cross-layer durations are computed only from a valid marker; otherwise null with a reason.
 */
describe("clock bridge marker", () => {
  beforeEach(() => resetClockBridgeForTests());

  it("is valid from a well-formed bracket and maps native nanos to the JS clock", () => {
    const bridge = recordClockBridgeMarker({ jsBeforeMs: 1000, jsAfterMs: 1010, nativeElapsedNs: 5_000_000_000 });
    expect(bridge).toMatchObject({ valid: true, uncertaintyMs: 5 });
    // native 5.0 s maps to the JS midpoint 1005 ms minus the native 5000 ms, so offset -3995 ms.
    expect(nativeNsToJsMs(6_000_000_000)).toBeCloseTo(1005 + 1000, 6);
  });

  it("rejects a missing native clock, a reversed bracket, and a non-finite JS clock with a reason", () => {
    expect(recordClockBridgeMarker({ jsBeforeMs: 1, jsAfterMs: 2, nativeElapsedNs: undefined })).toEqual({ valid: false, reason: "no_native_clock" });
    expect(recordClockBridgeMarker({ jsBeforeMs: 9, jsAfterMs: 2, nativeElapsedNs: 1 })).toEqual({ valid: false, reason: "bad_bracket" });
    expect(recordClockBridgeMarker({ jsBeforeMs: Number.NaN, jsAfterMs: 2, nativeElapsedNs: 1 })).toEqual({ valid: false, reason: "bad_js_clock" });
  });

  it("returns null with the reason for cross-layer durations when there is no valid origin sync", () => {
    expect(crossLayerDurationMs(100, 6_000_000_000)).toEqual({ durationMs: null, reason: "no_origin_sync" });
    recordClockBridgeMarker({ jsBeforeMs: 1000, jsAfterMs: 1000, nativeElapsedNs: 0 });
    expect(crossLayerDurationMs(100, 6_000_000_000)).toEqual({ durationMs: null, reason: "no_native_clock" });
    expect(getClockBridge().valid).toBe(false);
  });

  it("computes a cross-layer duration once the origin sync is valid", () => {
    recordClockBridgeMarker({ jsBeforeMs: 1000, jsAfterMs: 1000, nativeElapsedNs: 5_000_000_000 });
    // native 5.0 s is JS 1000 ms, so native 5.2 s is JS 1200 ms. From JS 1100 ms that is +100 ms.
    const { durationMs, reason } = crossLayerDurationMs(1100, 5_200_000_000);
    expect(durationMs).toBeCloseTo(100, 6);
    expect(reason).toBe("none");
  });
});
