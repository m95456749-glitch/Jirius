import type { ConversationalMood } from "../conversation/emotionalMomentum";

export interface VoiceProsody { rate: number; pitch: number; postSentenceGapMs: number; }
const MAP: Record<ConversationalMood, VoiceProsody> = {
  playful: { rate: 1.08, pitch: 1.06, postSentenceGapMs: 120 },
  empathic: { rate: 0.94, pitch: 0.96, postSentenceGapMs: 320 },
  serious: { rate: 1, pitch: 0.98, postSentenceGapMs: 250 },
  contemplative: { rate: 0.97, pitch: 0.99, postSentenceGapMs: 220 },
  neutral: { rate: 1, pitch: 1, postSentenceGapMs: 0 },
};
/** Bounded Web Speech settings; intentionally avoids extreme pitch/rate changes. */
export function prosodyForMood(mood: ConversationalMood): VoiceProsody {
  const value = MAP[mood];
  return { ...value, rate: Math.max(0.9, Math.min(1.1, value.rate)), pitch: Math.max(0.94, Math.min(1.06, value.pitch)) };
}
