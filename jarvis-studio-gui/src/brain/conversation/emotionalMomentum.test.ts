import { describe, expect, it } from "vitest";
import { EmotionalMomentumManager } from "./emotionalMomentum";

describe("EmotionalMomentumManager", () => {
  it("keeps playful warmth across neutral turns", () => {
    const state = new EmotionalMomentumManager();
    expect(state.observeUser("خیلی خوشحالم، عالیه!")).toBe("playful");
    expect(state.observeUser("یه چیزی بپرسم؟")).toBe("playful");
  });
  it("immediately suppresses playful mood for somber input", () => {
    const state = new EmotionalMomentumManager();
    state.observeUser("خیلی خوشحالم");
    expect(state.observeUser("غمگینم و دلم گرفته")).toBe("empathic");
  });
});
