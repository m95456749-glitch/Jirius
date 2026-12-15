import { describe, it, expect } from "vitest";
import { SpeechSentenceBuffer } from "./sentenceBuffer";

describe("speech sentence buffer", () => {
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
