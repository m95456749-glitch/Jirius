/**
 * Incremental sentence boundaries for streamed speech. Only punctuation actually present
 * in assistant prose can end a chunk. The first response has a whitespace-only
 * six-word readiness split to start TTS earlier; it never treats commas as boundaries.
 * Unbalanced Markdown is held until its closing marker arrives.
 */

import { prepareTtsText } from "../formatting";

export class SpeechSentenceBuffer {
  private pending = "";
  private emittedFirstChunk = false;

  constructor(private readonly language: "fa" | "en") {}

  push(delta: string): string[] {
    this.pending += delta;
    return this.drain(false);
  }

  finish(): string[] {
    return this.drain(true);
  }

  reset(): void {
    this.pending = "";
    this.emittedFirstChunk = false;
  }

  private drain(final: boolean): string[] {
    const chunks: string[] = [];
    while (this.pending) {
      let end = nextBoundary(this.pending, final);
      while (end >= 0 && hasUnclosedMarkdown(this.pending.slice(0, end))) {
        end = nextBoundary(this.pending, final, end);
      }
      if (end < 0 && !final && !this.emittedFirstChunk && !hasUnclosedMarkdown(this.pending)) {
        // Start preparing the first response audio once a useful opening fragment
        // exists; whitespace only, never a comma. Keep the entire buffer for all
        // later chunks so normal sentence boundaries and existing punctuation policy
        // are unchanged.
        end = firstUsefulFragmentBoundary(this.pending);
      }
      if (end < 0) {
        // Long streamed clauses without sentence punctuation must not monopolize
        // the playback queue. Split only at whitespace; commas are deliberately
        // not boundaries (Phase 4.10). Keep ordinary short fragments buffered.
        if (!final && this.pending.length > LONG_UNPUNCTUATED_LIMIT && !hasSentencePunctuation(this.pending)) {
          end = longWhitespaceBoundary(this.pending);
        }
        if (end < 0) break;
      }
      const raw = this.pending.slice(0, end);
      const clean = prepareTtsText(raw, this.language);
      if (clean) {
        chunks.push(clean);
        this.emittedFirstChunk = true;
      }
      this.pending = this.pending.slice(end).replace(/^[\s]+/u, "");
    }
    if (final && this.pending) {
      const clean = prepareTtsText(this.pending, this.language);
      if (clean) chunks.push(clean);
      this.pending = "";
    }
    return chunks;
  }
}

const FIRST_FRAGMENT_WORDS = 6;

/** First-audio optimization: split only at a whitespace boundary after six words. */
function firstUsefulFragmentBoundary(text: string): number {
  const words = [...text.matchAll(/\S+/gu)];
  if (words.length <= FIRST_FRAGMENT_WORDS) return -1;
  for (let wordIndex = FIRST_FRAGMENT_WORDS - 1; wordIndex < Math.min(words.length - 1, 8); wordIndex++) {
    const boundary = words[wordIndex];
    const end = (boundary?.index ?? -1) + (boundary?.[0].length ?? 0);
    if (end > 0 && end < text.length && /\s/u.test(text[end]!) && !/[,،]$/u.test(boundary?.[0] ?? ""))
      return end;
  }
  return -1;
}

const LONG_UNPUNCTUATED_LIMIT = 160;

function hasSentencePunctuation(text: string): boolean {
  return /[.!?؟۔。;؛\r\n]/u.test(text);
}

/** Split long unpunctuated prose at a nearby whitespace, never in the middle of a word. */
function longWhitespaceBoundary(text: string): number {
  const limit = Math.min(LONG_UNPUNCTUATED_LIMIT, text.length - 1);
  const boundary = text.lastIndexOf(" ", limit);
  const tab = text.lastIndexOf("\t", limit);
  const newline = text.lastIndexOf("\n", limit);
  const end = Math.max(boundary, tab, newline);
  return end > 0 ? end : -1;
}

/** Decimal-safe sentence punctuation; Unicode numbers include Persian and Arabic-Indic digits. */
const sentenceDelimiterRegex = /(?:(?<!\p{N})[.!?؟]+(?!\p{N})|[۔。;؛]|[\r\n])/gu;

/** End offset of the next complete clause, including its punctuation; -1 if not ready. */
function nextBoundary(text: string, final: boolean, start = 0): number {
  sentenceDelimiterRegex.lastIndex = start;
  let match: RegExpExecArray | null;
  while ((match = sentenceDelimiterRegex.exec(text)) !== null) {
    const i = match.index;
    const token = match[0];
    if (token === "\n" || token === "\r") {
      let end = i + token.length;
      while (end < text.length && (text[end] === "\n" || text[end] === "\r")) end++;
      return i > 0 ? i : end;
    }
    const endOfPunctuation = i + token.length;
    if (token.includes(".") && /(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|e\.g|i\.e|vs))$/i.test(text.slice(0, endOfPunctuation)))
      continue;

    let end = endOfPunctuation;
    while (end < text.length && /["'”’»)\]}]/u.test(text[end]!)) end++;
    if (end < text.length && !/\s/u.test(text[end]!)) continue;
    if (end === text.length && !final && end === text.length) return end;
    return end;
  }
  return -1;
}

function hasUnclosedMarkdown(text: string): boolean {
  for (const fence of ["```", "~~~"]) {
    if (text.split(fence).length % 2 === 0) return true;
  }
  for (const marker of ["**", "__", "~~"]) {
    if (text.split(marker).length % 2 === 0) return true;
  }
  const ticks = text.match(/(?<!`)`+(?!`)/g)?.length ?? 0;
  if (ticks % 2 !== 0) return true;
  // Inline * / _ may be arithmetic or identifiers. Only defer when they look like an
  // opening Markdown marker; ordinary "3 * 4" and snake_case remain speakable.
  if (/(^|\s)[*_](?=\S)[^*_]*$/u.test(text)) return true;
  if (text.includes("[") && !text.includes("]")) return true;
  if (/\]\([^)]*$/u.test(text)) return true;
  return false;
}
