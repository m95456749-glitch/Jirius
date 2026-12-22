/** Conservative spoken-Persian cleanup for Dilara: colloquial forms plus safe pause markers.
 * Markers are plain text here; EdgeTtsWebSocket turns only [micro-pause] into SSML.
 */
export function naturalizePersianSpeech(input: string): string {
  return input
    .replace(/می\s*‌?گویم/gu, "می‌گم")
    .replace(/می\s*‌?خواهم/gu, "می‌خوام")
    .replace(/می\s*‌?شود/gu, "می‌شه")
    .replace(/نمی\s*‌?شود/gu, "نمی‌شه")
    // Copula only as a standalone word/suffix; do not alter parts of other words.
    .replace(/([\p{Script=Arabic}\p{M}‌]+) است(?=\s|[.!؟?،؛,:]|$)/gu, "$1ه")
    .replace(/(^|\s)است(?=\s|[.!؟?،؛,:]|$)/gu, "$1هست")
    .replace(/\.\.\.|…/gu, " [micro-pause] ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\[micro-pause\] */g, " [micro-pause] ")
    .trim();
}
