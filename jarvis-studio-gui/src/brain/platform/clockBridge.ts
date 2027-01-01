/**
 * NEX-M7-05 step 2: clock bridge between the WebView (performance.now, ms) and Android
 * (SystemClock.elapsedRealtimeNanos). One marker is taken per capture start from the invoke
 * round trip: JS samples before and after, native samples inside. The midpoint is the origin sync.
 * The uncertainty is half the bracket. No polling, no timers, no per-frame work.
 */
export type ClockBridgeReason = "none" | "no_origin_sync" | "no_native_clock" | "bad_bracket" | "bad_js_clock";

export type ClockBridgeState =
  | { valid: true; offsetMs: number; uncertaintyMs: number; reason: "none" }
  | { valid: false; reason: Exclude<ClockBridgeReason, "none"> };

export interface ClockBridgeMarkerInput {
  jsBeforeMs: number;
  jsAfterMs: number;
  nativeElapsedNs: unknown;
}

let bridge: ClockBridgeState = { valid: false, reason: "no_origin_sync" };

/** Records the marker from one invoke bracket. A malformed bracket replaces nothing valid with garbage. */
export function recordClockBridgeMarker(input: ClockBridgeMarkerInput): ClockBridgeState {
  const { jsBeforeMs, jsAfterMs, nativeElapsedNs } = input;
  let next: ClockBridgeState;
  if (!Number.isFinite(jsBeforeMs) || !Number.isFinite(jsAfterMs)) {
    next = { valid: false, reason: "bad_js_clock" };
  } else if (jsAfterMs < jsBeforeMs) {
    next = { valid: false, reason: "bad_bracket" };
  } else if (typeof nativeElapsedNs !== "number" || !Number.isFinite(nativeElapsedNs) || nativeElapsedNs <= 0) {
    next = { valid: false, reason: "no_native_clock" };
  } else {
    const midJsMs = (jsBeforeMs + jsAfterMs) / 2;
    next = {
      valid: true,
      offsetMs: midJsMs - nativeElapsedNs / 1e6,
      uncertaintyMs: (jsAfterMs - jsBeforeMs) / 2,
      reason: "none",
    };
  }
  bridge = next;
  return next;
}

export function getClockBridge(): ClockBridgeState {
  return bridge;
}

/** Maps a native elapsedRealtimeNanos value onto the JS clock. Null without a valid origin sync. */
export function nativeNsToJsMs(nativeNs: number): number | null {
  if (!bridge.valid || !Number.isFinite(nativeNs)) return null;
  return nativeNs / 1e6 + bridge.offsetMs;
}

/**
 * Cross-layer duration from a JS timestamp to a native timestamp. Null with the reason when the
 * origin sync is not valid; a duration is never invented from an unsynced clock.
 */
export function crossLayerDurationMs(jsMs: number, nativeNs: number): { durationMs: number | null; reason: ClockBridgeReason } {
  if (!bridge.valid) return { durationMs: null, reason: bridge.reason };
  const mapped = nativeNsToJsMs(nativeNs);
  if (mapped === null) return { durationMs: null, reason: "no_native_clock" };
  return { durationMs: mapped - jsMs, reason: "none" };
}

export function resetClockBridgeForTests(): void {
  bridge = { valid: false, reason: "no_origin_sync" };
}
