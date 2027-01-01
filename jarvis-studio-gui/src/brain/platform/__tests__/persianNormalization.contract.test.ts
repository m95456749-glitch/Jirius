import { describe, expect, it } from "vitest";
import { normalizePersianTranscript } from "../stt";

/**
 * Contract for the Persian transcript normalizer (Track W). It maps Arabic yeh/kaf to Persian only, trims
 * whitespace, and must leave English words and commands untouched. Regression guard: these were already
 * true on the base commit; no defect was found here.
 */
describe("normalizePersianTranscript contract", () => {
  it("maps Arabic yeh and kaf to Persian forms", () => {
    expect(normalizePersianTranscript("كتاب ميز")).toBe("کتاب میز");
    expect(normalizePersianTranscript("يك")).toBe("یک");
  });

  it.each([
    "open youtube",
    "volume 40",
    "timer 5 minutes",
    "yt",
    "open yt",
    "Open YouTube",
  ])("leaves the English command %j byte-for-byte unchanged", (command) => {
    expect(normalizePersianTranscript(command)).toBe(command);
  });

  it("keeps ZWNJ (half-space) inside Persian words", () => {
    const word = "می‌خواهم";
    expect(normalizePersianTranscript(word)).toBe(word);
    expect(normalizePersianTranscript(word).includes("\u200c")).toBe(true);
  });

  it("normalizes only the Arabic letters in a mixed Persian/English utterance", () => {
    const mixed = "اسم من يوسف است، open yt کن و volume 40 بده";
    expect(normalizePersianTranscript(mixed)).toBe("اسم من یوسف است، open yt کن و volume 40 بده");
  });

  it("trims surrounding whitespace only", () => {
    expect(normalizePersianTranscript("  سلام open  ")).toBe("سلام open");
    expect(normalizePersianTranscript("")).toBe("");
  });

  it("does not create or remove words: token count is preserved", () => {
    const text = "يك دو سه open timer 5";
    expect(normalizePersianTranscript(text).split(/\s+/).length).toBe(text.split(/\s+/).length);
  });
});
