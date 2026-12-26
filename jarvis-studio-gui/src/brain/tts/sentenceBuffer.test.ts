import { describe, it, expect } from "vitest";
import { SpeechSentenceBuffer } from "./sentenceBuffer";

describe("speech sentence buffer", () => {
  it("releases the first useful fragment at six words, never on a comma, then uses sentence boundaries", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("one two three four five ")).toEqual([]);
    expect(buffer.push("six, seven eight ")).toEqual(["one two three four five six، seven"]);
    expect(buffer.push("continues. Next reply starts here with seven words ")).toEqual(["eight continues."]);
    expect(buffer.finish()).toEqual(["Next reply starts here with seven words"]);
  });
  it("releases a sentence as soon as its real boundary arrives", () => {
    const buffer = new SpeechSentenceBuffer("fa");
    expect(buffer.push("سلام. ")).toEqual(["سلام."]);
  });
  it("preserves authentic commas without adding punctuation", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("Thanks, how are you? ")).toEqual(["Thanks، how are you?"]);
  });
  it("merges short Persian and English comma clauses across deltas", () => {
    for (const [language, prefix, suffix, expected] of [
      ["fa", "مرسی،", " تو چه خبر؟", "مرسی، تو چه خبر؟"],
      ["en", "Thanks,", " how are you?", "Thanks، how are you?"],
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

  it("keeps comma clauses together until long unpunctuated prose needs a whitespace flush", () => {
    const buffer = new SpeechSentenceBuffer("en");
    const text = `${"word ".repeat(33)}tail`;
    expect(text.length).toBeGreaterThan(160);
    const chunks = buffer.push(text);
    expect(chunks.length).toBe(1);
    expect(chunks[0]).toMatch(/^word/);
    expect(chunks[0]).not.toMatch(/,$/);
    const rest = buffer.finish();
    expect([...chunks, ...rest].join(" ").replace(/\\s+/g, " ").trim()).toBe(text.trim());
  });

  it("does not split short comma-only clauses", () => {
    const buffer = new SpeechSentenceBuffer("en");
    expect(buffer.push("One, two, three ")).toEqual([]);
    expect(buffer.finish()).toEqual(["One، two، three"]);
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
