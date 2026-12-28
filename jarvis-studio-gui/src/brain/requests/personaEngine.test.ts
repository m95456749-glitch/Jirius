import { describe, expect, it } from "vitest";
import personaConfig from "../../config/persona.config.json";
import {
  compilePersonaPrompt,
  estimatePersonaPromptTokens,
  PERSONA_PROMPT_BUDGET_TOKENS,
  PERSONA_SYSTEM_ANCHOR,
} from "./personaEngine";

describe("personaEngine", () => {
  it("compiles all structured persona sections from the isolated JSON spec", () => {
    const prompt = compilePersonaPrompt(personaConfig);
    for (const text of [
      "نکس / NEX",
      "Samantha-inspired",
      "peer-to-peer equal companion",
      "تهرانی محاوره‌ای زنده و معیار",
      "من یک مدل زبانی هستم",
      "ببین...",
      "راستش...",
      "خب...",
      "دقیقاً!",
      "unknowns",
      "biological body",
      "Privacy-first",
      "Microsoft Content Safety",
      "Edge TTS Terms of Service",
    ]) expect(prompt).toContain(text);
  });

  it("keeps the compiled system anchor within its conservative token-planning budget", () => {
    expect(PERSONA_SYSTEM_ANCHOR).toBe(compilePersonaPrompt());
    expect(estimatePersonaPromptTokens(PERSONA_SYSTEM_ANCHOR)).toBeLessThan(PERSONA_PROMPT_BUDGET_TOKENS);
  });

  it("fails closed if an extended persona exceeds the planned prompt budget", () => {
    const oversized = {
      ...personaConfig,
      behavioral_boundaries: {
        ...personaConfig.behavioral_boundaries,
        privacy: "private detail ".repeat(400),
      },
    };
    expect(() => compilePersonaPrompt(oversized)).toThrow(/planning budget/);
  });
});
