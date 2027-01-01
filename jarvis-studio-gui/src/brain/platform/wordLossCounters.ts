/**
 * Track W: content-free counters for words that could not reach the chat. The keys are a fixed set
 * and the values are numbers. Nothing here stores text, audio, or a provider payload.
 */
export const WORD_LOSS_COUNTERS = ["word_lost_stt_error"] as const;
export type WordLossCounter = (typeof WORD_LOSS_COUNTERS)[number];

const counts: Record<WordLossCounter, number> = { word_lost_stt_error: 0 };

/** One call per failed speech-to-text result (never per retry, never per character). */
export function countWordLoss(counter: WordLossCounter): void {
  counts[counter] += 1;
}

export function getWordLossCounters(): Readonly<Record<WordLossCounter, number>> {
  return { ...counts };
}

export function resetWordLossCounters(): void {
  for (const key of WORD_LOSS_COUNTERS) counts[key] = 0;
}
