import { describe, expect, it } from "vitest";
import { naturalizePersianSpeech } from "./persianNaturalizer";

describe("Persian speech naturalizer", () => {
  it("uses familiar spoken contractions without changing unrelated words", () => {
    expect(naturalizePersianSpeech("می‌گویم می‌خواهم می‌شود نمی‌شود خوب است هوا سرد است"))
      .toBe("می‌گم می‌خوام می‌شه نمی‌شه خوبه هوا سرده");
  });

  it("converts ellipses into a safe native 250ms pause marker", () => {
    expect(naturalizePersianSpeech("هوم... ببین… شاید"))
      .toBe("هوم [micro-pause] ببین [micro-pause] شاید");
  });

  it("represents pauses as a trusted internal marker rather than injecting SSML", () => {
    const result = naturalizePersianSpeech("این خوب است...");
    expect(result).not.toContain("<");
    expect(result).toBe("این خوبه [micro-pause]");
  });
});
