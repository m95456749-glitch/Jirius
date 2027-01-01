import { beforeEach, describe, expect, it } from "vitest";
import { countWordLoss, getWordLossCounters, resetWordLossCounters } from "../wordLossCounters";

describe("word-loss counters are content-free and exact", () => {
  beforeEach(() => resetWordLossCounters());

  it("counts each failed STT result once under word_lost_stt_error", () => {
    expect(getWordLossCounters()).toEqual({ word_lost_stt_error: 0 });
    countWordLoss("word_lost_stt_error");
    countWordLoss("word_lost_stt_error");
    expect(getWordLossCounters()).toEqual({ word_lost_stt_error: 2 });
  });

  it("exposes only numeric fields with fixed keys (no text, no audio)", () => {
    countWordLoss("word_lost_stt_error");
    const snapshot = getWordLossCounters();
    expect(Object.keys(snapshot)).toEqual(["word_lost_stt_error"]);
    expect(Object.values(snapshot).every((value) => typeof value === "number")).toBe(true);
  });

  it("returns a copy so a caller cannot change the counters", () => {
    const snapshot = getWordLossCounters() as Record<string, number>;
    snapshot.word_lost_stt_error = 99;
    expect(getWordLossCounters().word_lost_stt_error).toBe(0);
  });
});
