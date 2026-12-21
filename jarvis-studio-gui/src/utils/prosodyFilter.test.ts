import { describe, expect, it } from "vitest";
import { processProsodyStream } from "./prosodyFilter";

describe("processProsodyStream", () => {
  it("removes known acoustic tokens and reports them in stream order", () => {
    expect(processProsodyStream("سلام [chuckle] خوبی؟ [pause][breath]")).toEqual({
      cleanTextForTTS: "سلام خوبی؟",
      detectedTokens: ["chuckle", "pause", "breath"],
    });
  });

  it("leaves ordinary bracketed text untouched", () => {
    expect(processProsodyStream("مقدار [x] برابر ۲ است")).toEqual({
      cleanTextForTTS: "مقدار [x] برابر ۲ است",
      detectedTokens: [],
    });
  });
});
