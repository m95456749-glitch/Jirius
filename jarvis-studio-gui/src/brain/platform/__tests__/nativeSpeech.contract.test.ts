import { afterEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { NativeAudioMicRecorder } from "../nativeSpeech";

describe("Kotlin to JS PCM WAV contract", () => {
  afterEach(() => vi.clearAllMocks());

  it("decodes the 44-byte WAV header and payload from the stop_capture response", async () => {
    const bytes = new Uint8Array(46);
    bytes.set(new TextEncoder().encode("RIFF"), 0);
    bytes.set(new TextEncoder().encode("WAVE"), 8);
    bytes.set(new TextEncoder().encode("fmt "), 12);
    bytes.set(new TextEncoder().encode("data"), 36);
    // 16-bit mono, 16 kHz, one PCM sample; two-byte payload.
    new DataView(bytes.buffer).setUint32(4, 38, true);
    new DataView(bytes.buffer).setUint32(40, 2, true);
    const audio = btoa(String.fromCharCode(...bytes));
    invokeMock.mockResolvedValue({ ok: true, id: "capture-1", done: true, speech: true, audio });
    const recorder = new NativeAudioMicRecorder();
    await recorder.start();
    const blob = await recorder.stop();
    expect(invokeMock).toHaveBeenNthCalledWith(1, "plugin:phone|start_capture", expect.objectContaining({ id: expect.any(String) }));
    expect(invokeMock).toHaveBeenNthCalledWith(2, "plugin:phone|stop_capture", expect.objectContaining({ id: expect.any(String) }));
    expect(blob.type).toBe("audio/wav");
    expect(blob.size).toBe(46);
    expect(new Uint8Array(await blob.arrayBuffer()).slice(0, 4)).toEqual(bytes.slice(0, 4));
  });
});
