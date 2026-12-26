import { describe, expect, it, vi } from "vitest";
import { isNewBarge, watchNativeBarge } from "./nativeBarge";

describe("native barge-in watcher", () => {
  it("treats only a strictly greater finite count as a new barge", () => {
    expect(isNewBarge(2, 3)).toBe(true);
    expect(isNewBarge(2, 2)).toBe(false);
    expect(isNewBarge(2, 1)).toBe(false);
    expect(isNewBarge(2, undefined)).toBe(false);
    expect(isNewBarge(2, Number.NaN)).toBe(false);
  });

  it("establishes a baseline, then fires once per new barge", async () => {
    const counts = [4, 4, 5, 5, 7];
    let i = 0;
    const onBarge = vi.fn();
    const queue: (() => unknown)[] = [];
    const watch = watchNativeBarge({
      state: async () => ({ bargeCount: counts[Math.min(i++, counts.length - 1)], bargePending: true }),
      onBarge,
      intervalMs: 100,
      setTimeoutFn: ((fn: () => unknown) => { queue.push(fn); return 1 as unknown as ReturnType<typeof setTimeout>; }) as unknown as typeof setTimeout,
      clearTimeoutFn: (() => {}) as unknown as typeof clearTimeout,
    });
    // Pump the injected scheduler by hand.
    for (let n = 0; n < 6 && queue.length; n += 1) {
      const fn = queue.shift()!;
      await fn();
    }
    expect(watch.count()).toBe(7);
    expect(onBarge).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it("never fires when the bridge is unavailable", async () => {
    const onBarge = vi.fn();
    const queue: (() => unknown)[] = [];
    const watch = watchNativeBarge({
      state: async () => { throw new Error("no bridge"); },
      onBarge,
      intervalMs: 100,
      setTimeoutFn: ((fn: () => unknown) => { queue.push(fn); return 2 as unknown as ReturnType<typeof setTimeout>; }) as unknown as typeof setTimeout,
      clearTimeoutFn: (() => {}) as unknown as typeof clearTimeout,
    });
    for (let n = 0; n < 3 && queue.length; n += 1) {
      const fn = queue.shift()!;
      await fn();
    }
    expect(onBarge).not.toHaveBeenCalled();
    watch.stop();
  });

  it("stops polling after stop()", async () => {
    const state = vi.fn(async () => ({ bargeCount: 0 }));
    const schedule = vi.fn(() => 3 as unknown as ReturnType<typeof setTimeout>);
    const watch = watchNativeBarge({
      state,
      onBarge: () => {},
      intervalMs: 100,
      setTimeoutFn: schedule as unknown as typeof setTimeout,
      clearTimeoutFn: (() => {}) as unknown as typeof clearTimeout,
    });
    watch.stop();
    state.mockClear();
    schedule.mockClear();
    await new Promise((r) => setTimeout(r, 5));
    expect(state).not.toHaveBeenCalled();
  });
});
