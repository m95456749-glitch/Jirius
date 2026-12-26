import { describe, expect, it } from "vitest";
import { buildSystemPrompt, COMPANION_PERSONA } from "./systemPrompt";
import { PERSONA_SYSTEM_ANCHOR } from "./personaEngine";
import type { BrainConfig } from "../config";

const cfg = { tier: "gemini", model: "gemini-3.6-flash", keys: {} } as BrainConfig;

describe("persona system anchor integration", () => {
  it("uses the JSON-compiled persona in the system prompt sent for each chat turn", () => {
    expect(COMPANION_PERSONA).toBe(PERSONA_SYSTEM_ANCHOR);
    const prompt = buildSystemPrompt(cfg, [], false, false, true);
    expect(prompt).toContain(PERSONA_SYSTEM_ANCHOR);
    expect(prompt.indexOf("IDENTITY")).toBeLessThan(prompt.indexOf("TOOL POLICY"));
    expect(prompt).toContain("SAFETY AND TRUST");
  });

  it("keeps per-request user facts after the stable persona/system prefix", () => {
    const none = buildSystemPrompt(cfg, [], false, false, true);
    const withFact = buildSystemPrompt(cfg, ["Lives in Pune"], false, false, true);
    expect(withFact.startsWith(none)).toBe(true);
    expect(withFact.slice(none.length)).toContain("USER CONTEXT");
    expect(withFact.slice(none.length)).toContain("Lives in Pune");
  });

  it("keeps the JSON persona anchor stable across language selection", () => {
    const english = buildSystemPrompt({ ...cfg, language: "en" }, [], false, false, true);
    const persian = buildSystemPrompt({ ...cfg, language: "fa" }, [], false, false, true);
    expect(english).toContain(PERSONA_SYSTEM_ANCHOR);
    expect(persian).toContain(PERSONA_SYSTEM_ANCHOR);
    expect(english).toContain("LANGUAGE (English)");
    expect(persian).toContain("LANGUAGE (فارسی)");
  });
});
