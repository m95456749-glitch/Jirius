import { describe, expect, it } from "vitest";
import { requireUsableWhisperAudio } from "./whisperAudioQuality";

function wav(amplitude: number, count = 1600): Blob {
  const bytes = new ArrayBuffer(44 + count * 2);
  const v = new DataView(bytes);
  v.setUint32(0, 0x52494646); v.setUint32(4, 36 + count * 2, true);
  v.setUint32(8, 0x57415645); v.setUint32(12, 0x666d7420);
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  v.setUint32(36, 0x64617461); v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) v.setInt16(44 + i * 2, Math.round(amplitude * Math.sin(i)), true);
  return new Blob([bytes], { type: "audio/wav" });
}

describe("conservative Whisper upload quality gate", () => {
  it("rejects empty blobs and header-only PCM", async () => {
    await expect(requireUsableWhisperAudio(new Blob())).rejects.toThrow();
    await expect(requireUsableWhisperAudio(wav(0, 0))).rejects.toThrow();
  });
  it("rejects silence and near-digital-floor PCM", async () => {
    await expect(requireUsableWhisperAudio(wav(0))).rejects.toThrow();
    await expect(requireUsableWhisperAudio(wav(2))).rejects.toThrow();
  });
  it("preserves quiet distant speech and brief recordings", async () => {
    await expect(requireUsableWhisperAudio(wav(30))).resolves.toBeUndefined();
    await expect(requireUsableWhisperAudio(wav(300, 80))).resolves.toBeUndefined();
  });
  it("does not pretend compressed byte size measures speech energy", async () => {
    await expect(requireUsableWhisperAudio(new Blob(["compressed"], { type: "audio/webm" }))).resolves.toBeUndefined();
  });
  it("honors cancellation before inspection", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(requireUsableWhisperAudio(wav(100), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
