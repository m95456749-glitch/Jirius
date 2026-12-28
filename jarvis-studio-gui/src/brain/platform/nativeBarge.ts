/**
 * JS-side watch of the NATIVE barge-in monitor.
 *
 * On the native wake path the main ASR already owns the microphone, so the renderer
 * cannot open a second `BargeInCapture` (see useVoice.js). Instead the Kotlin
 * `AndroidBargeInMonitor` holds the `VOICE_COMMUNICATION` mic + hardware AEC/NS and
 * reports a confirmed barge through `companion state` (`bargeCount` / `bargePending`).
 *
 * This module polls that counter while NEX is speaking and reports each NEW barge
 * exactly once. It never uploads audio and never reads the microphone itself — the
 * caller stops AudioTrack and returns to listening. Pure, injectable and bounded so it
 * is unit-testable without Tauri.
 */

export interface NativeBargeDeps {
  /** Reads the native `companion state` reply; may reject (bridge unavailable). */
  state: () => Promise<{ bargeCount?: number; bargePending?: boolean } | null>;
  /** Called once per newly confirmed barge. */
  onBarge: () => void;
  /** Poll cadence in ms (thermal-aware callers may stretch it). */
  intervalMs?: number;
  /** setTimeout/clearTimeout injection for tests. */
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export interface NativeBargeWatch {
  /** The last observed barge count (baseline when started). */
  count(): number;
  stop(): void;
}

/** True when `next` is a fresh barge beyond the baseline we last reported. */
export function isNewBarge(lastSeen: number, next: number | undefined): boolean {
  return typeof next === "number" && Number.isFinite(next) && next > lastSeen;
}

export function watchNativeBarge(deps: NativeBargeDeps): NativeBargeWatch {
  const interval = Math.max(100, deps.intervalMs ?? 250);
  const setT = deps.setTimeoutFn ?? setTimeout;
  const clearT = deps.clearTimeoutFn ?? clearTimeout;
  let lastSeen = -1;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tick = async () => {
    if (stopped) return;
    try {
      const reply = await deps.state();
      if (!stopped && reply) {
        const next = reply.bargeCount;
        if (lastSeen < 0) {
          // First read establishes the baseline — barges before this watch are stale.
          lastSeen = typeof next === "number" ? next : 0;
        } else if (isNewBarge(lastSeen, next)) {
          lastSeen = next as number;
          deps.onBarge();
        }
      }
    } catch {
      /* bridge unavailable: keep watching without firing */
    }
    if (!stopped) timer = setT(() => void tick(), interval) as ReturnType<typeof setTimeout>;
  };

  timer = setT(() => void tick(), interval) as ReturnType<typeof setTimeout>;
  return {
    count: () => lastSeen,
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearT(timer as never);
    },
  };
}
