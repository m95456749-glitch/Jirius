import type { ConversationalMood } from "../conversation/emotionalMomentum";

const FILLERS: Partial<Record<ConversationalMood, readonly string[]>> = {
  empathic: ["می‌فهمم...", "اوخ...", "آروم باش..."],
  contemplative: ["هوم...", "ببین...", "راستش..."],
  playful: ["وای!", "آخیش!", "جدی؟!"],
};
const pauses = new Map([["،", 190], [",", 190], ["؛", 280], [";", 280], ["…", 300], ["...", 300]]);

/** Conservative Persian speech cleanup; filler insertion is limited to the first clause. */
export function naturalizePersian(text: string, mood: ConversationalMood): string {
  let result = text
    .replace(/[\u064B-\u065F\u0670]/gu, "")
    .replace(/\s+([،؛,.!?؟])/gu, "$1")
    .replace(/([،؛,.!?؟])(?=\S)/gu, "$1 ")
    .replace(/\s{2,}/gu, " ")
    .trim();
  if (!result || !/[\u0600-\u06FF]/u.test(result)) return result;
  const choices = FILLERS[mood];
  if (choices && !/^(?:اوخ|می‌فهمم|آروم باش|هوم|ببین|راستش|وای|آخیش|جدی)[!؟.،…]/u.test(result)) {
    result = `${choices[0]} ${result}`;
  }
  // Keep narrow no-break joiners in Persian compounds; avoid collapsing punctuation.
  return result;
}

/** Rhythm pause following Persian clause punctuation, in milliseconds. */
export function clausePauseMs(punctuation: string, mood: ConversationalMood): number {
  const base = pauses.get(punctuation) ?? 0;
  if (!base) return 0;
  return mood === "empathic" ? Math.min(350, base + 60) : mood === "playful" ? Math.max(150, base - 30) : base;
}
