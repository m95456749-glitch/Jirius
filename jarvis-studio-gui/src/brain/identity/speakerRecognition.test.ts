import { describe, expect, it } from "vitest";
import { unavailableSpeakerRecognizer } from "./speakerRecognition";

describe("offline speaker identity contract", () => {
  it("never guesses Owner or Other Speaker without an enrolled offline model", async () => {
    const result = await unavailableSpeakerRecognizer.identify({
      samples: new Float32Array(16_000),
      sampleRateHz: 16_000,
    });
    expect(result).toEqual({ identity: "unknown", confidence: 0, reason: "unavailable" });
  });
  it("rejects too-short samples as Unknown", async () => {
    const result = await unavailableSpeakerRecognizer.identify({ samples: new Float32Array(10), sampleRateHz: 16_000 });
    expect(result.identity).toBe("unknown");
    expect(result.reason).toBe("insufficient-audio");
  });
});
