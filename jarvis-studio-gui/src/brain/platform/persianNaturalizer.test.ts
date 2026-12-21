import { describe, expect, it } from "vitest";
import { clausePauseMs, naturalizePersian } from "./persianNaturalizer";
import { prosodyForMood } from "./prosodyMapper";

describe("Persian speech naturalization", () => {
  it("adds a mood-appropriate Persian conversational lead-in", () => {
    expect(naturalizePersian("سلام، خوبی؟", "empathic")).toMatch(/^می‌فهمم\.\.\./);
    expect(naturalizePersian("Hello there", "playful")).toBe("Hello there");
  });
  it("maps clause pauses and bounded voice profiles", () => {
    expect(clausePauseMs("،", "empathic")).toBe(250);
    expect(prosodyForMood("playful")).toMatchObject({ rate: 1.08, pitch: 1.06, postSentenceGapMs: 120 });
    expect(prosodyForMood("empathic").rate).toBeGreaterThan(0.9);
  });
});
