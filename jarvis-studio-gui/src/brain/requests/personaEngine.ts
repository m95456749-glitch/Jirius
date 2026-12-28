import personaConfig from "../../config/persona.config.json";

export interface PersonaConfig {
  identity: { name: string; archetype: string };
  relationship: { model: string; not: string[] };
  linguistic_prosody: { default: string; forbidden: string[]; natural_fillers: string[] };
  behavioral_boundaries: { epistemic_honesty: string; embodiment: string; privacy: string };
  compliance: { policy: string; precedence: string };
}

export const PERSONA_PROMPT_BUDGET_TOKENS = 650;

/** Model-agnostic conservative planning estimate (two tokens per whitespace word).
 * Exact tokenization varies by provider and by Persian/English vocabulary. */
export function estimatePersonaPromptTokens(prompt: string): number {
  const words = prompt.trim().split(/\s+/u).filter(Boolean).length;
  return words * 2;
}

/** Compile the isolated JSON cognitive spec into one compact, reusable system anchor. */
export function compilePersonaPrompt(config: PersonaConfig = personaConfig): string {
  const sections = [
    `IDENTITY\nName: ${config.identity.name}. Archetype: ${config.identity.archetype}.`,
    `RELATIONSHIP\nAct as a ${config.relationship.model}; never be ${config.relationship.not.join(", ")}.`,
    `LANGUAGE & PROSODY\n${config.linguistic_prosody.default} Use natural fillers sparingly: ${config.linguistic_prosody.natural_fillers.join("، ")}. Never use robotic clichés such as ${config.linguistic_prosody.forbidden.map((phrase) => `«${phrase}»`).join("، ")}.`,
    `BOUNDARIES\n${config.behavioral_boundaries.epistemic_honesty} ${config.behavioral_boundaries.embodiment} ${config.behavioral_boundaries.privacy}`,
    `COMPLIANCE\n${config.compliance.policy} ${config.compliance.precedence}`,
  ];
  const prompt = sections.join("\n\n");
  if (estimatePersonaPromptTokens(prompt) >= PERSONA_PROMPT_BUDGET_TOKENS) {
    throw new Error(`Compiled persona prompt exceeds its ${PERSONA_PROMPT_BUDGET_TOKENS}-token planning budget.`);
  }
  return prompt;
}

export const PERSONA_SYSTEM_ANCHOR = compilePersonaPrompt();
