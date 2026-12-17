/**
 * Incremental, conservative sentence boundaries for streamed speech. The provider's JSON/tool
 * framing is handled before this class; its input is assistant prose only. Unbalanced Markdown
 * is held until its closing marker arrives so we never speak half of a formatting token.
 */

import { stripMarkdownForSpeech } from "../formatting";

/** Words that still trigger the first-chunk flush when no punctuation has arrived yet. */
export const FIRST_CHUNK_WORDS = 7;

export class SpeechSentenceBuffer {
  private pending = "";
  private emitted = false;

  constructor(private readonly language: "fa" | "en", private readonly firstWords = 0) {}

  push(delta: string): string[] {
    this.pending += delta;
    return this.drain(false);
  }

  finish(): string[] {
    return this.drain(true);
  }

  reset(): void {
    this.pending = "";
    this.emitted = false;
  }

  private drain(final: boolean): string[] {
    const chunks: string[] = [];
    while (this.pending) {
      let end = nextBoundary(this.pending, final);
      while (end >= 0 && hasUnclosedMarkdown(this.pending.slice(0, end))) {
        end = nextBoundary(this.pending, final, end);
      }
      if (end < 0 && !this.emitted && this.firstWords > 0 && !hasUnclosedMarkdown(this.pending)) {
        const words = [...this.pending.matchAll(/\S+\s+/gu)];
        const last = words[this.firstWords - 1];
        if (last) end = last.index! + last[0].length;
      }
      if (end < 0) break;
      const raw = this.pending.slice(0, end);
      const clean = stripMarkdownForSpeech(raw, this.language);
      if (clean) { chunks.push(clean); this.emitted = true; }
      this.pending = this.pending.slice(end).replace(/^[\s]+/u, "");
    }
    if (final && this.pending) {
      const clean = stripMarkdownForSpeech(this.pending, this.language);
      if (clean) { chunks.push(clean); this.emitted = true; }
      this.pending = "";
    }
    return chunks;
  }
}

/** End offset of the next complete clause, including its punctuation; -1 if not ready. */
function nextBoundary(text: string, final: boolean, start = 0): number {
  for (let i = start; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\n" || char === "\r") {
      let end = i + 1;
      while (end < text.length && (text[end] === "\n" || text[end] === "\r")) end++;
      return i > 0 ? i : end;
    }
    if (!".!?؟۔;؛".includes(char)) continue;
    // A tiny comma clause ("مرسی،" / "Thanks,") should share one Edge
    // request with what follows, including when the comma ends a network delta.
    if ((char === "," || char === "،") &&
        (text.slice(0, i).match(/[\p{L}\p{N}]+(?:\u200C[\p{L}\p{N}]+)*/gu)?.length ?? 0) < 4) continue;
    if (char === "." && /\d/.test(text[i - 1] ?? "") && /\d/.test(text[i + 1] ?? "")) continue;
    if (char === "." && /(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|e\.g|i\.e|vs))$/i.test(text.slice(0, i + 1)))
      continue;

    let end = i + 1;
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
