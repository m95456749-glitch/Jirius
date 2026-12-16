import { describe, it, expect } from "vitest";
import { BargeInGate, pcmWav } from "./bargeIn";

describe("local AEC barge-in gate", () => {
  it("discards settling/noise, requires sustained speech, and ends at 1000ms", () => {
    const gate = new BargeInGate();
    for (let i = 0; i < 4; i++) expect(gate.tick(.004, 80)).toBeNull();
    expect(gate.tick(.2, 80)).toBeNull();
    expect(gate.tick(.004, 80)).toBeNull();
    expect(gate.triggered).toBe(false);
    expect(gate.tick(.2, 80)).toBeNull();
    expect(gate.tick(.2, 80)).toBeNull();
    expect(gate.tick(.2, 80)).toBe("start");
    for (let i = 0; i < 12; i++) expect(gate.tick(.004, 80)).toBeNull();
    expect(gate.tick(.004, 80)).toBe("end");
  });
  it("never triggers on stable room noise or nonfinite input", () => {
    const gate = new BargeInGate();
    for (let i = 0; i < 750; i++) expect(gate.tick(.01, 80)).toBeNull();
    expect(gate.tick(NaN, 80)).toBeNull();
    expect(gate.tick(1, 0)).toBeNull();
    expect(gate.triggered).toBe(false);
  });
  it("bounds captured speech to 15 seconds even without silence", () => {
    const gate = new BargeInGate();
    for (let i = 0; i < 4; i++) gate.tick(.004, 80);
    for (let i = 0; i < 3; i++) gate.tick(.2, 80);
    for (let i = 0; i < 187; i++) expect(gate.tick(.2, 80)).toBeNull();
    expect(gate.tick(.2, 80)).toBe("end");
  });
  it("encodes bounded mono PCM with explicit rate, not an empty upload", async () => {
    const blob = pcmWav([new Float32Array([-2, 0, 2])], 48000);
    const view = new DataView(await blob.arrayBuffer());
    expect(blob.type).toBe("audio/wav");
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(40, true)).toBe(6);
    expect(view.getInt16(44, true)).toBe(-32768);
    expect(view.getInt16(48, true)).toBe(32767);
  });
});
