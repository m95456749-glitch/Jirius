import { describe, it, expect } from "vitest";
import { SpeechSentenceBuffer } from "./sentenceBuffer";

describe("speech sentence buffer", () => {
  it("waits for real punctuation instead of cutting a sentence at a word-count threshold", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("one two three four five six seven eight nine ")).toEqual([]);
    expect(buffer.push("continues. ")).toEqual(["one two three four five six seven eight nine continues."]);
    expect(buffer.finish()).toEqual([]);
  });
  it("releases a sentence as soon as its real boundary arrives", () => {
    const buffer = new SpeechSentenceBuffer("fa");
    expect(buffer.push("سلام. ")).toEqual(["سلام."]);
  });
  it("preserves authentic commas without adding punctuation", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("Thanks, how are you? ")).toEqual(["Thanks, how are you?"]);
  });
  it("merges short Persian and English comma clauses across deltas", () => {
    for (const [language, prefix, suffix, expected] of [
      ["fa", "مرسی،", " تو چه خبر؟", "مرسی، تو چه خبر؟"],
      ["en", "Thanks,", " how are you?", "Thanks, how are you?"],
    ] as const) {
      const buffer = new SpeechSentenceBuffer(language);
      expect(buffer.push(prefix)).toEqual([]);
      expect(buffer.push(suffix)).toEqual([expected]);
      expect(buffer.finish()).toEqual([]);
    }
  });
  it("streams a comma clause only after four words", () => {
    const buffer = new SpeechSentenceBuffer("fa");
    expect(buffer.push("این یک مثال است، ")).toEqual(["این یک مثال است،"]);
    expect(buffer.push("این هم ادامه دارد، ")).toEqual(["این هم ادامه دارد،"]);
    expect(buffer.finish()).toEqual([]);
  });

  it("keeps short comma clauses buffered until a sentence boundary", () => {
    const buffer = new SpeechSentenceBuffer("fa");
    expect(buffer.push("خب، ")).toEqual([]);
    expect(buffer.push("این خوبه؟")).toEqual(["خب، این خوبه؟"]);
  });

  it("holds unfinished prose and drains the last sentence", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("Hello")).toEqual([]);
    expect(buffer.push(" world. Next")).toEqual(["Hello world."]);
    expect(buffer.finish()).toEqual(["Next"]);
  });
  it("discards a failed route and handles Persian punctuation", () => {
    const buffer = new SpeechSentenceBuffer("fa");
    buffer.push("پاسخ ناقص");
    buffer.reset();
    expect(buffer.push("سلام؟ ")).toEqual(["سلام؟"]);
    expect(buffer.finish()).toEqual([]);
  });
  it("does not leak unfinished markdown", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("**Hello. ")).toEqual([]);
    expect(buffer.push("World**. ")).toEqual(["Hello. World."]);
  });
});
