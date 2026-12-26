/**
 * Presentation helpers shared by the chat renderer and text-to-speech.
 *
 * The model is allowed to use normal Markdown for a readable transcript, but a
 * speech engine should receive the words, not Markdown punctuation. Keeping the
 * parsing here means the visible and spoken versions cannot drift apart.
 */

export type MathSegment = {
  kind: "math";
  /** The TeX between the delimiters. */
  content: string;
  /** `$$…$$` or `\[…\]`: on a line of its own. */
  display: boolean;
  /** The whole thing as written, delimiters included: shown when it can't be drawn. */
  source: string;
};

/** Inline `code`: shown literally, never parsed for emphasis or math. */
export type CodeSegment = { kind: "code"; content: string };

export type InlineMarkdownSegment =
  | { kind: "text"; content: string }
  | { kind: "bold"; content: string }
  | { kind: "boldItalic"; content: string }
  | CodeSegment
  | MathSegment;

/**
 * Inline code as CommonMark has it: a run of N backticks closed by a run of exactly N, on
 * one line. "```x```" on a line of its own is inline code too (see FENCE_OPEN). Matched
 * before math and emphasis, so `$PATH` and `__init__` inside it stay as written.
 */
const CODE = /(?<!`)(`+)([^`\n](?:[^\n]*?[^`\n])?)\1(?!`)/g;

/** CommonMark drops one space each side, so `` `x` `` can show a backtick. */
const unpad = (s: string) => (/^ .*\S.* $/.test(s) ? s.slice(1, -1) : s);

/**
 * TeX math as models write it. Display first: `$$…$$` and `\[…\]` may span lines. Inline:
 * `\(…\)`, and `$…$` read the way Pandoc reads it so prices stay prices: the opening `$`
 * is followed by a non-space, the closing one follows a non-space and isn't followed by a
 * digit ("$5 and $10" is not math, "$x^2$" is).
 */
const MATH =
  /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/g;

/** Code and math held out of the emphasis parse: `x__1` or `a**b` inside TeX is not bold. */
const HELD = /\uE000(\d+)\uE001/;

function mathOf(whole: string, groups: Array<string | undefined>): MathSegment {
  const [d1, d2, i1, i2] = groups;
  return {
    kind: "math",
    content: (d1 ?? d2 ?? i1 ?? i2 ?? "").trim(),
    display: d1 !== undefined || d2 !== undefined,
    source: whole,
  };
}

/**
 * Split the small, safe Markdown subset that NEX renders inline: emphasis, inline code
 * and TeX math. Structured [CHART]/[TABLE] blocks are handled by ResponseRenderer itself.
 * No HTML is ever interpreted; math is drawn by KaTeX with its trust option off.
 */
export function inlineMarkdownSegments(text: string): InlineMarkdownSegment[] {
  const source = text ?? "";
  const atoms: Array<CodeSegment | MathSegment> = [];
  const hold = (seg: CodeSegment | MathSegment) => {
    atoms.push(seg);
    return `\uE000${atoms.length - 1}\uE001`;
  };
  const held = source.includes("\uE000")
    ? source
    : source
        .replace(CODE, (_whole: string, _ticks: string, body: string) =>
          hold({ kind: "code", content: unpad(body) }),
        )
        .replace(MATH, (whole: string, ...groups: Array<string | undefined>) =>
          // `$` spanning a held code span is not math: leave it, the code comes back.
          whole.includes("\uE000") ? whole : hold(mathOf(whole, groups.slice(0, 4))),
        );
  const out: InlineMarkdownSegment[] = [];
  // Long markers must come first: otherwise ***important*** would be parsed as
  // ** + *important rather than bold+italic text.
  const emphasis = /(\*\*\*|___|\*\*|__)(?=\S)([\s\S]*?\S)\1/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = emphasis.exec(held)) !== null) {
    if (match.index > cursor) out.push({ kind: "text", content: held.slice(cursor, match.index) });
    const marker = match[1];
    out.push({
      kind: marker.length === 3 ? "boldItalic" : "bold",
      content: match[2],
    });
    cursor = match.index + match[0].length;
  }

  if (cursor < held.length) out.push({ kind: "text", content: held.slice(cursor) });
  if (!atoms.length) return out.length ? out : [{ kind: "text", content: source }];
  // Put the code and math back where they were held, splitting a bold run around them.
  return out.flatMap((seg) =>
    seg.kind === "math" || seg.kind === "code"
      ? [seg]
      : seg.content
          .split(new RegExp(HELD.source, "g"))
          .flatMap((part, i): InlineMarkdownSegment[] =>
            i % 2 ? [atoms[Number(part)]!] : part ? [{ kind: seg.kind, content: part }] : [],
          ),
  );
}

// ── Math, spoken ──

const GREEK = new Set(
  "alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi varphi chi psi omega".split(
    " ",
  ),
);

const SPOKEN: Record<string, string> = {
  int: "the integral of",
  iint: "the double integral of",
  oint: "the contour integral of",
  sum: "the sum of",
  prod: "the product of",
  lim: "the limit of",
  infty: "infinity",
  cdot: "times",
  times: "times",
  div: "divided by",
  pm: "plus or minus",
  mp: "minus or plus",
  le: "is less than or equal to",
  leq: "is less than or equal to",
  ge: "is greater than or equal to",
  geq: "is greater than or equal to",
  ne: "is not equal to",
  neq: "is not equal to",
  approx: "is approximately",
  equiv: "is equivalent to",
  to: "to",
  rightarrow: "to",
  Rightarrow: "implies",
  implies: "implies",
  iff: "if and only if",
  in: "in",
  partial: "partial",
  nabla: "del",
  degree: "degrees",
  circ: "degrees",
  ln: "the natural log of",
  log: "log",
  sin: "sine",
  cos: "cosine",
  tan: "tangent",
  ldots: "and so on",
  cdots: "and so on",
  dots: "and so on",
};

/** An nth root as said aloud. */
function root(n: string): string {
  const k = n.trim();
  return k === "2" ? "the square root" : k === "3" ? "the cube root" : `the ${k}th root`;
}

/** A power as said aloud: squared, cubed, or "to the power of". */
function power(exp: string): string {
  const e = exp.trim();
  if (e === "2") return " squared ";
  if (e === "3") return " cubed ";
  return ` to the power of ${e} `;
}

/**
 * TeX as words for text-to-speech: `\frac{1}{x^9}` is "1 over x to the power of 9".
 * Innermost groups first, repeated until nothing changes, so nesting reads in order.
 */
export function mathToSpeech(tex: string): string {
  let t = (tex ?? "")
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)[lr]?\b/g, "")
    .replace(/\\[,;:! ]|\\q?quad\b|~/g, " ")
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|mbox)\s*\{([^{}]*)\}/g, " $1 ");
  for (let pass = 0; pass < 12; pass++) {
    const before = t;
    t = t
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, " $1 over $2 ")
      .replace(
        /\\sqrt\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g,
        (_m, n: string, x: string) => ` ${root(n)} of ${x} `,
      )
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, " the square root of $1 ")
      .replace(
        /\\(int|sum|prod)\s*_\s*\{([^{}]*)\}\s*\^\s*\{([^{}]*)\}/g,
        (_m, op: string, lo: string, hi: string) =>
          ` ${SPOKEN[op]!.replace(/ of$/, "")} from ${lo} to ${hi} of `,
      )
      .replace(
        /\\(int|sum|prod)\s*_\s*([^\s{}\\])\s*\^\s*([^\s{}\\])/g,
        (_m, op: string, lo: string, hi: string) =>
          ` ${SPOKEN[op]!.replace(/ of$/, "")} from ${lo} to ${hi} of `,
      )
      .replace(/\\lim\s*_\s*\{([^{}]*)\}/g, " the limit as $1 of ")
      .replace(/\^\s*\{([^{}]*)\}/g, (_m, e: string) => power(e))
      .replace(/\^\s*([^\s{}\\])/g, (_m, e: string) => power(e))
      .replace(/_\s*\{([^{}]*)\}/g, " sub $1 ")
      .replace(/_\s*([^\s{}\\])/g, " sub $1 ");
    // Plain grouping braces go only once nothing above applies, and never a fraction's or
    // root's own arguments: those are read by the rules above on the next pass.
    if (t === before)
      t = t.replace(/(?<!\\(?:[dt]?frac|sqrt)\s*)(?<![}\]]\s*)\{([^{}]*)\}/g, " $1 ");
    if (t === before) break;
  }
  return t
    .replace(/\\([A-Za-z]+)/g, (_m, name: string) =>
      SPOKEN[name]
        ? ` ${SPOKEN[name]} `
        : GREEK.has(name)
          ? ` ${name.replace(/^var/, "")} `
          : ` ${name} `,
    )
    .replace(/\\./g, " ")
    .replace(/\s*=\s*/g, " equals ")
    .replace(/\s*\+\s*/g, " plus ")
    .replace(/(^|\s)-\s*/g, "$1minus ")
    .replace(/\s+-\s*/g, " minus ")
    .replace(/(\S)\s*-\s*(\S)/g, "$1 minus $2")
    .replace(/\s*<\s*/g, " is less than ")
    .replace(/\s*>\s*/g, " is greater than ")
    .replace(/\s*\*\s*/g, " times ")
    .replace(/\s*\/\s*/g, " over ")
    .replace(/[{}&]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every piece of math in a text replaced by its spoken words. */
export function speakMath(text: string): string {
  return (text ?? "").replace(MATH, (whole: string, ...args: unknown[]) => {
    const words = mathToSpeech(
      mathOf(whole, args.slice(0, 4) as Array<string | undefined>).content,
    );
    const at = args[4] as number;
    const all = args[5] as string;
    // A space only where the words would otherwise run into a neighbouring word.
    const pad = (c: string | undefined) => (c && /\w/.test(c) ? " " : "");
    return words ? `${pad(all[at - 1])}${words}${pad(all[at + whole.length])}` : "";
  });
}

// ── Code blocks ──

export type FencedBlock =
  { kind: "text"; content: string } | { kind: "code"; lang: string; content: string };

// A backtick fence's info string has no backtick: "```x```" on one line is inline code.
const FENCE_OPEN = /^\s{0,3}(`{3,}(?!.*`)|~{3,})\s*([\w+#.-]*)[^\n]*$/;

/**
 * Split fenced code blocks (```html … ```) out of a reply, with the language named on the
 * opening fence. A fence never closed runs to the end, as Markdown has it.
 */
export function splitCodeFences(text: string): FencedBlock[] {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: FencedBlock[] = [];
  let prose: string[] = [];
  const flush = () => {
    const content = prose.join("\n").trim();
    if (content) out.push({ kind: "text", content });
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i]!.match(FENCE_OPEN);
    if (!open) {
      prose.push(lines[i]!);
      continue;
    }
    flush();
    const fence = open[1]!;
    const code: string[] = [];
    for (i++; i < lines.length; i++) {
      const close = lines[i]!.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length) break;
      code.push(lines[i]!);
    }
    out.push({ kind: "code", lang: open[2]!.toLowerCase(), content: code.join("\n") });
  }
  flush();
  return out.length ? out : [{ kind: "text", content: text ?? "" }];
}

/** Whether a code block is a page (or picture) that can be previewed: named HTML or SVG,
 *  or unnamed and starting like one. */
export function isPreviewableCode(lang: string, code: string): boolean {
  if (["html", "htm", "xhtml", "svg"].includes((lang ?? "").toLowerCase())) return true;
  return !lang && /^\s*(?:<!doctype\s+html|<html[\s>]|<svg[\s>])/i.test(code ?? "");
}

/**
 * The page a Preview runs: the HTML block, plus the reply's CSS and JavaScript blocks when
 * the model split them out (it usually writes style.css and script.js beside index.html).
 */
export function previewPage(html: string, siblings: FencedBlock[] = []): string {
  const of = (langs: string[]) =>
    siblings
      .filter((b): b is Extract<FencedBlock, { kind: "code" }> => b.kind === "code")
      .filter((b) => langs.includes(b.lang))
      .map((b) => b.content)
      .join("\n");
  const css = of(["css"]);
  const js = of(["js", "javascript"]);
  let page = html;
  if (css) {
    const style = `<style>\n${css}\n</style>`;
    page = /<\/head>/i.test(page) ? page.replace(/<\/head>/i, `${style}</head>`) : style + page;
  }
  if (js) {
    const script = `<script>\n${js.replace(/<\/script/gi, "<\\/script")}\n</script>`;
    page = /<\/body>/i.test(page) ? page.replace(/<\/body>/i, `${script}</body>`) : page + script;
  }
  return page;
}

export type TextBlock =
  { kind: "text"; content: string } | { kind: "table"; header: string[]; rows: string[][] };

const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** One pipe-table row's cells; `\|` is a literal pipe inside a cell. */
function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
}

/**
 * Split GitHub-style pipe tables (a header row, a `|---|:--:|` divider, body rows) out of
 * a reply. Models write them for any comparison, and shown raw they were rows of pipes.
 */
export function splitMarkdownTables(text: string): TextBlock[] {
  const lines = (text ?? "").split("\n");
  const out: TextBlock[] = [];
  let prose: string[] = [];
  const flush = () => {
    const content = prose.join("\n").trim();
    if (content) out.push({ kind: "text", content });
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const divider = lines[i + 1];
    if (
      !line.includes("|") ||
      divider === undefined ||
      !divider.includes("|") ||
      !TABLE_DIVIDER.test(divider)
    ) {
      prose.push(line);
      continue;
    }
    const header = tableCells(line);
    const rows: string[][] = [];
    for (i += 2; i < lines.length && lines[i]!.includes("|") && lines[i]!.trim(); i++) {
      // Every row as wide as the header, so a short row doesn't shift its neighbours.
      const cells = tableCells(lines[i]!);
      rows.push(header.map((_, c) => cells[c] ?? ""));
    }
    i--;
    flush();
    out.push({ kind: "table", header, rows });
  }
  flush();
  return out.length ? out : [{ kind: "text", content: text ?? "" }];
}

export type DocBlock =
  | TextBlock
  | { kind: "heading"; level: number; content: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; content: string }
  | { kind: "code"; content: string; lang?: string }
  | { kind: "rule" };

/**
 * A document artifact's Markdown as blocks: the subset artifacts.ts asks the writer for
 * (headings, paragraphs, lists, quotes, code blocks, rules, tables, **bold**). Nested
 * lists come out flat. Rendered by React, so nothing in it can become HTML.
 */
export function documentBlocks(text: string): DocBlock[] {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: DocBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.join("").trim()) out.push(...splitMarkdownTables(para.join("\n")));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      flush();
      const lang = (line.match(/^\s*```\s*([\w+#.-]*)/)?.[1] ?? "").toLowerCase();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      out.push({ kind: "code", content: code.join("\n"), ...(lang ? { lang } : {}) });
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)[\s#]*$/);
    const item = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (!line.trim()) flush();
    else if (heading) {
      flush();
      out.push({ kind: "heading", level: heading[1]!.length, content: heading[2]! });
    } else if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ kind: "rule" });
    } else if (item) {
      flush();
      const last = out[out.length - 1];
      const ordered = /\d/.test(item[1]!);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[2]!);
      else out.push({ kind: "list", ordered, items: [item[2]!] });
    } else if (quote) {
      flush();
      const last = out[out.length - 1];
      if (last?.kind === "quote" && /^\s*>/.test(lines[i - 1] ?? ""))
        last.content += `\n${quote[1]}`;
      else out.push({ kind: "quote", content: quote[1]! });
    } else para.push(line);
  }
  flush();
  return out;
}

/**
 * Convert decimal digits to words for a natural voice. Digit grouping, dates/times and
 * identifiers stay intact: those are clearer when the speech engine reads their digits.
 */
function numberToSpeechWords(text: string, language: "fa" | "en"): string {
  const ascii = text.replace(/[۰-۹٠-٩]/g, (digit) => {
    const code = digit.charCodeAt(0);
    const value = code >= 0x06f0 ? code - 0x06f0 : code - 0x0660;
    return String(value);
  });
  const smallEn = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
  ];
  const tensEn = [
    "",
    "",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
  ];
  const smallFa = [
    "صفر",
    "یک",
    "دو",
    "سه",
    "چهار",
    "پنج",
    "شش",
    "هفت",
    "هشت",
    "نه",
    "ده",
    "یازده",
    "دوازده",
    "سیزده",
    "چهارده",
    "پانزده",
    "شانزده",
    "هفده",
    "هجده",
    "نوزده",
  ];
  const tensFa = ["", "", "بیست", "سی", "چهل", "پنجاه", "شصت", "هفتاد", "هشتاد", "نود"];
  const hundredsFa = [
    "",
    "یکصد",
    "دویست",
    "سیصد",
    "چهارصد",
    "پانصد",
    "ششصد",
    "هفتصد",
    "هشتصد",
    "نهصد",
  ];
  const scalesEn = ["", "thousand", "million", "billion", "trillion"];
  const scalesFa = ["", "هزار", "میلیون", "میلیارد", "تریلیون"];

  const underThousand = (value: number): string => {
    if (language === "en") {
      if (value < 20) return smallEn[value]!;
      if (value < 100)
        return `${tensEn[Math.floor(value / 10)]}${value % 10 ? `-${smallEn[value % 10]}` : ""}`;
      return `${smallEn[Math.floor(value / 100)]} hundred${value % 100 ? ` ${underThousand(value % 100)}` : ""}`;
    }
    const parts: string[] = [];
    if (value >= 100) {
      parts.push(hundredsFa[Math.floor(value / 100)]!);
      value %= 100;
    }
    if (value >= 20) {
      parts.push(tensFa[Math.floor(value / 10)]!);
      value %= 10;
    }
    if (value > 0) parts.push(smallFa[value]!);
    return parts.join(" و ");
  };

  const integerWords = (digits: string): string | null => {
    const normalized = digits.replace(/[,_]/g, "");
    if (!/^\d+$/.test(normalized) || normalized.length > 15) return null;
    const number = BigInt(normalized);
    if (number === 0n) return smallEn[0]! && (language === "fa" ? smallFa[0]! : smallEn[0]!);
    const groups: number[] = [];
    let rest = number;
    while (rest > 0n) {
      groups.push(Number(rest % 1000n));
      rest /= 1000n;
    }
    if (groups.length > scalesEn.length) return null;
    const parts: string[] = [];
    for (let index = groups.length - 1; index >= 0; index--) {
      const value = groups[index]!;
      if (!value) continue;
      const scale = language === "fa" ? scalesFa[index]! : scalesEn[index]!;
      if (language === "fa" && index === 1 && value === 1) parts.push(scale);
      else parts.push([underThousand(value), scale].filter(Boolean).join(" "));
    }
    return parts.join(language === "fa" ? " و " : " ");
  };

  return ascii.replace(
    /(?<![\p{L}\p{N}])([\d](?:[\d,_]*[\d])?)(?:([.,٫])([\d]+))?(?![\p{L}\p{N}])/gu,
    (
      whole,
      integer: string,
      separator: string | undefined,
      fraction: string | undefined,
      at: number,
      source: string,
    ) => {
      // Dates, times, versions and phone-like identifiers are best read as written.
      const before = source[at - 1] ?? "";
      const after = source[at + whole.length] ?? "";
      if (/[/:+-]/.test(before) || /[/:+-]/.test(after)) return whole;
      if (/[^\d۰-۹٠-٩]/u.test(integer)) return whole;
      const spokenInteger = integerWords(integer);
      if (!spokenInteger) return whole;
      if (!separator || !fraction) return spokenInteger;
      const spokenFraction = [...fraction]
        .map((digit) => (language === "fa" ? smallFa[Number(digit)]! : smallEn[Number(digit)]!))
        .join(language === "fa" ? " " : " ");
      return language === "fa"
        ? `${spokenInteger} ممیز ${spokenFraction}`
        : `${spokenInteger} point ${spokenFraction}`;
    },
  );
}

/**
 * Normalize the words passed to speech after Markdown has been removed. The optional
 * language also speaks numeric values as words; omitting it preserves the public helper's
 * historical behavior for display/test callers.
 */
export function stripMarkdownForSpeech(text: string, language?: "fa" | "en"): string {
  // Code is for reading on screen, not aloud: a page of HTML read out took minutes.
  const prose = splitCodeFences(text ?? "")
    .filter((b) => b.kind === "text")
    .map((b) => b.content)
    .join("\n");
  // Math is said as words: "1 over x to the power of 9", never "dollar backslash frac".
  // A table is read row by row, its cells separated by pauses rather than "vertical bar".
  let spoken = splitMarkdownTables(speakMath(prose))
    .map((b) =>
      b.kind === "text" ? b.content : [b.header, ...b.rows].map((r) => r.join(", ")).join(".\n"),
    )
    .join("\n");

  // Say a link's useful label, never its punctuation or URL. Images work the
  // same way: their alt text is the only spoken portion.
  spoken = spoken
    .replace(/!\[([^\]]*)\]\([^\s)]+(?:\s+[^)]*)?\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^\s)]+(?:\s+[^)]*)?\)/g, "$1")
    .replace(/\x60{1,3}([^\x60]+)\x60{1,3}/g, "$1")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*(?:-{3,}|_{3,}|\*\s*\*\s*\*)\s*$/gm, "")
    // "* item" is a bullet too (Gemini's usual one); "*word*" emphasis has no space after.
    .replace(/^(\s*)[-+*]\s+/gm, "$1")
    .replace(/^(\s*)[•◦▪‣⁃]\s*/gm, "$1")
    .replace(/^(\s*)\d+[.)]\s+/gm, "$1")
    // Keep readable HTML text but never ask TTS to pronounce tag names or attributes.
    .replace(/<\/?[a-z][^>]*>/gi, "");

  // Markdown bold/italic markers are formatting, not words. Run the longest
  // marker first so ***bold*** is consumed as one unit. The single-marker cases
  // deliberately require paired markers, preserving genuine arithmetic symbols.
  for (const marker of ["***", "___", "**", "__", "*", "_"]) {
    const escaped = marker.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const re = new RegExp("(^|[^\\w\\\\])" + escaped + "(?=\\S)([\\s\\S]*?\\S)" + escaped, "gm");
    spoken = spoken.replace(re, "$1$2");
  }

  spoken = spoken
    .normalize("NFC")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[\uFE0E\uFE0F\u200B\u200D\u2060\uFEFF\u{1F3FB}-\u{1F3FF}]/gu, "")
    // Preserve Persian half-spaces as canonical U+200C, but remove stray surrounding
    // whitespace and duplicate joiners that make Edge TTS split words unnaturally.
    .replace(/\u200C+/g, "\u200C")
    .replace(/[ \t]*\u200C[ \t]*/g, "\u200C")
    .replace(/(\S) {2,}/g, "$1 ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return language ? numberToSpeechWords(spoken, language) : spoken;
}

/** A text run tagged for the voice whose alphabet it uses. */
export interface TtsTextSegment {
  text: string;
  language: "fa" | "en";
}

/** Split by writing system before applying any locale-specific pronunciation rules. */
export function splitSpeechTextByLanguage(
  text: string,
  defaultLanguage: "fa" | "en" = "fa",
): TtsTextSegment[] {
  const chars = [...text];
  if (!chars.length) return [];
  const languages: Array<"fa" | "en" | null> = chars.map((char) => {
    if (/\p{Script=Arabic}/u.test(char)) return "fa";
    if (/\p{Script=Latin}/u.test(char)) return "en";
    return null;
  });
  let previous: "fa" | "en" | null = null;
  for (let i = 0; i < languages.length; i++) {
    if (languages[i] == null && previous != null) languages[i] = previous;
    else if (languages[i] != null) previous = languages[i];
  }
  let next: "fa" | "en" | null = null;
  for (let i = languages.length - 1; i >= 0; i--) {
    if (languages[i] == null && next != null) languages[i] = next;
    else if (languages[i] != null) next = languages[i];
  }
  const segments: TtsTextSegment[] = [];
  let language = languages[0] ?? defaultLanguage;
  let value = "";
  chars.forEach((char, index) => {
    const current = languages[index] ?? defaultLanguage;
    if (current !== language && value) {
      segments.push({ text: value, language });
      value = "";
    }
    language = current;
    value += char;
  });
  if (value) segments.push({ text: value, language });
  return segments;
}

/** Millisecond silence targets between punctuation-delimited speech segments. */
export const TTS_PAUSE_MS = {
  phrase: 120,
  sentence: 300,
  paragraph: 450,
  maximum: 700,
} as const;

/** Keep all generated pauses bounded, including values arriving from a stream bridge. */
export function capTtsPauseMs(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(TTS_PAUSE_MS.maximum, Math.round(value)))
    : 0;
}

/** Pause selected only from an actual terminal punctuation mark; never from word count. */
export function punctuationPauseMs(text: string): number {
  const source = text ?? "";
  if (/\n\s*\n/u.test(source)) return capTtsPauseMs(TTS_PAUSE_MS.paragraph);
  const punctuation = source
    .trim()
    .replace(/["'”’»)}\]]+$/u, "")
    .slice(-1);
  if (punctuation && ".!?؟۔".includes(punctuation)) return capTtsPauseMs(TTS_PAUSE_MS.sentence);
  if (punctuation && ",،;؛:".includes(punctuation)) return capTtsPauseMs(TTS_PAUSE_MS.phrase);
  return 0;
}

/** Prepare each script run independently; Latin text is never transliterated. */
export function prepareTtsSegments(text: string, language: "fa" | "en"): TtsTextSegment[] {
  const plain = normalizeTtsPunctuation(stripMarkdownForSpeech(text));
  return splitSpeechTextByLanguage(plain, language)
    .map((segment) => {
      const normalized =
        segment.language === "fa" ? numberToSpeechWords(segment.text, "fa") : segment.text;
      return {
        language: segment.language,
        text: segment.language === "fa" ? normalizePersianTts(normalized) : normalized,
      };
    })
    .filter((segment) => segment.text.length > 0);
}

/** Flatten script-aware pronunciation cleanup into one literal text payload; this does not select or change a voice. */
export function prepareTtsText(text: string, language: "fa" | "en"): string {
  return prepareTtsSegments(text, language)
    .map((segment) => segment.text)
    .join("");
}

/** Normalize model punctuation without adding SSML or removing meaningful prosody cues. */
export function normalizeTtsPunctuation(input: string): string {
  return (input ?? "")
    .replace(/,{1,}/gu, "،")
    .replace(/،{2,}/gu, "،")
    .replace(/\.{2,}/gu, ".")
    .replace(/؟{2,}/gu, "؟")
    .replace(/!{2,}/gu, "!")
    .replace(/([!?؟.!]){2,}/gu, (_run) =>
      _run.includes("؟") ? "؟" : _run.includes("!") ? "!" : ".",
    )
    .replace(/[ \t]{2,}/gu, " ");
}

/** Canonicalize Persian half-spaces without inserting prosody punctuation or pauses. */
export function normalizePersianTts(input: string): string {
  return input
    .replace(/(^|[^\p{L}])((?:ن?می))\s+([\u0600-\u06FF])/gu, "$1$2‌$3")
    .replace(
      /([\u0600-\u06FF]{2,})\s+(ام|ایم|اید|اند|است|اش|ات|مان|تان|شان)(?=$|[^\u0600-\u06FF])/gu,
      "$1‌$2",
    )
    .replace(/‌{2,}/gu, "‌");
}
