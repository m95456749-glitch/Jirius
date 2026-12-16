import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../platform/deviceTelemetry", () => ({ fetchNativeStats: vi.fn() }));
import { fetchNativeStats } from "../../platform/deviceTelemetry";
import { deviceStatus } from "./device";
import { clock } from "./schedule";
const deps = () => ({
  platform: {
    clock: {
      setAlarm: vi.fn(async () => ({ ok: true, summary: "Clock opened, unverified" })),
      setTimer: vi.fn(async () => ({ ok: true, summary: "Clock opened, unverified" })),
    },
  },
});
describe("voice device status", () => {
  it("reports native battery values and identifies battery temperature", async () => {
    vi.mocked(fetchNativeStats).mockResolvedValue({ batteryPct: 42, charging: true, temp: 35.4 });
    const result = await deviceStatus({ type: "device_status" }, {} as never);
    expect(result.summary).toContain("42");
    expect(result.summary).toContain("35.4");
    expect(result.summary).toContain("دمای باتری");
  });
  it("does not claim success for absent or invalid sensor readings", async () => {
    vi.mocked(fetchNativeStats).mockResolvedValue({ batteryPct: -1, temp: NaN });
    expect((await deviceStatus({ type: "device_status" }, {} as never)).ok).toBe(false);
  });
  it("preserves a real zero or subzero battery temperature", async () => {
    vi.mocked(fetchNativeStats).mockResolvedValue({ batteryPct: 0, temp: -2 });
    const result = await deviceStatus({ type: "device_status" }, {} as never);
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ batteryPct: 0, batteryTemperatureC: -2 });
  });
  it("never invents stats when native telemetry is unavailable", async () => {
    vi.mocked(fetchNativeStats).mockResolvedValue(null);
    expect((await deviceStatus({ type: "device_status" }, {} as never)).ok).toBe(false);
  });
});
describe("voice clock", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  it("passes a ten minute timer to the real Clock bridge", async () => {
    const d = deps();
    await clock({ type: "clock", do: "timer", seconds: 600 }, d as never);
    expect(d.platform.clock.setTimer).toHaveBeenCalledWith(600, "");
  });
  it("does not silently replace tomorrow with today", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 10, 6, 0));
    const d = deps();
    expect(
      (await clock({ type: "clock", do: "alarm", hour: 7, minute: 0, day: "tomorrow" }, d as never))
        .ok,
    ).toBe(false);
    expect(d.platform.clock.setAlarm).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it("requests tomorrow 07 when it is the next Clock occurrence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 10, 12, 0));
    const d = deps();
    const r = await clock(
      { type: "clock", do: "alarm", hour: 7, minute: 0, day: "tomorrow" },
      d as never,
    );
    expect(d.platform.clock.setAlarm).toHaveBeenCalledWith(7, 0, "", "");
    expect(r.summary).toContain("unverified");
    vi.useRealTimers();
  });
});
