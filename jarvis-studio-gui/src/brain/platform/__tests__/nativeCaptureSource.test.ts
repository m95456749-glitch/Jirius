import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

import { NativeAudioMicRecorder } from "../nativeSpeech";

/**
 * NEX-M7-05 step 1: the capture source (wake / follow_up / manual) travels from JS to the native layer.
 * Only the Tauri invoke boundary is mocked.
 */
beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (_cmd: string, args: { id?: string }) => ({ ok: true, id: args?.id, done: false, listening: true }));
});

describe("capture source is passed explicitly to native start_capture", () => {
  it("sends follow_up when the recorder is started for a follow-up", async () => {
    const recorder = new NativeAudioMicRecorder();
    await recorder.start({ source: "follow_up" });
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|start_capture", expect.objectContaining({ source: "follow_up" }));
    await recorder.cancel();
  });

  it("sends wake for a native wake handoff and manual for a tap", async () => {
    const wake = new NativeAudioMicRecorder();
    await wake.start({ source: "wake" });
    await wake.cancel();
    const manual = new NativeAudioMicRecorder();
    await manual.start({ source: "manual" });
    await manual.cancel();
    const sent = invokeMock.mock.calls
      .filter(([cmd]) => cmd === "plugin:phone|start_capture")
      .map(([, args]) => (args as { source: string }).source);
    expect(sent).toEqual(["wake", "manual"]);
  });

  it("falls back to unknown (never a guessed source) when no source is given", async () => {
    const recorder = new NativeAudioMicRecorder();
    await recorder.start();
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|start_capture", expect.objectContaining({ source: "unknown" }));
    await recorder.cancel();
  });
});

describe("start_capture records one clock bridge marker", () => {
  it("brackets the native reply and makes the origin sync valid", async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (_cmd: string, args: { id?: string }) => ({
      ok: true, id: args?.id, done: false, listening: true, elapsedRealtimeNanos: 7_000_000_000,
    }));
    const { getClockBridge, resetClockBridgeForTests } = await import("../clockBridge");
    resetClockBridgeForTests();
    const recorder = new NativeAudioMicRecorder();
    await recorder.start({ source: "manual" });
    expect(getClockBridge()).toMatchObject({ valid: true });
    await recorder.cancel();
  });
});
