import { describe, it, expect } from "vitest";
import { FIRST_CHUNK_WORDS, SpeechSentenceBuffer } from "./sentenceBuffer";

describe("speech sentence buffer", () => {
  it("releases the first seven complete words without waiting for end punctuation in live mode", () => {
    expect(FIRST_CHUNK_WORDS).toBe(7);
    const buffer = new SpeechSentenceBuffer("en", FIRST_CHUNK_WORDS);
    expect(buffer.push("one two three four five six ")).toEqual([]);
    expect(buffer.push("seven eight nine ")).toEqual(["one two three four five six seven"]);
    expect(buffer.finish()).toEqual(["eight nine"]);
  });
  it("releases the first sentence as soon as its boundary arrives, before more words follow", () => {
    const buffer = new SpeechSentenceBuffer("fa", FIRST_CHUNK_WORDS);
    expect(buffer.push("سلام. ")).toEqual(["سلام."]);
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
  it("keeps every comma clause in one request", () => {
    const buffer = new SpeechSentenceBuffer("fa");
    expect(buffer.push("این یک مثال است، ")).toEqual([]);
    expect(buffer.push("خب، ")).toEqual([]);
    expect(buffer.finish()).toEqual(["این یک مثال است، خب،"]);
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
