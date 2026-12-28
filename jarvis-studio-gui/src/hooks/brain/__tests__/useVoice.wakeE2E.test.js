import { describe, expect, it, vi } from "vitest";
import { WakeWordListener } from "../../../brain/platform/wakeword";

const WAV = btoa("RIFF....WAVEfmt ");

describe("native wake handoff to STT and command delivery", () => {
  it("transcribes the native pre-roll and dispatches the resulting command", async () => {
    const onCommand = vi.fn();
    const transcribe = vi.fn(async (blob) => {
      expect(blob.type).toBe("audio/wav");
      return "امروز هوا در تهران چطوره؟"; // native acoustic detection can gate a transcript without wake words
    });
    const listener = new WakeWordListener({
      isBusy: () => false,
      onCommand,
      onError: vi.fn(),
      transcribe,
    });
    listener.on = true;
    await listener.onWake({ wav: WAV, speech: true, nativeHandoff: true });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith("امروز هوا در تهران چطوره؟", expect.objectContaining({ heardAt: expect.any(Number) }));
  });
});
