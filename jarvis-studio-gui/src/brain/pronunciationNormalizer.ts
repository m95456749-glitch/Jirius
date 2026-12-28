/**
 * Conservative, TTS-only Persian pronunciation cleanup. Rules are contextual and
 * operate on a transient string; callers must never store this output as transcript text.
 */
export const ENABLE_PRONUNCIATION_NORMALIZER = true;

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const DIGITS = `${FA_DIGITS}${AR_DIGITS}0123456789`;
const digitMap = new Map<string, string>([
  ...[...FA_DIGITS].map((digit, index) => [digit, String(index)] as const),
  ...[...AR_DIGITS].map((digit, index) => [digit, String(index)] as const),
]);
const digitWords = ["صفر", "یک", "دو", "سه", "چهار", "پنج", "شش", "هفت", "هشت", "نه"];
const underTwenty = ["", "یک", "دو", "سه", "چهار", "پنج", "شش", "هفت", "هشت", "نه", "ده", "یازده", "دوازده", "سیزده", "چهارده", "پانزده", "شانزده", "هفده", "هجده", "نوزده"];
const tens = ["", "", "بیست", "سی", "چهل", "پنجاه", "شصت", "هفتاد", "هشتاد", "نود"];
const hundreds = ["", "یکصد", "دویست", "سیصد", "چهارصد", "پانصد", "ششصد", "هفتصد", "هشتصد", "نهصد"];
const scales = ["", "هزار", "میلیون", "میلیارد", "تریلیون"];

function asciiDigits(value: string): string {
  return [...value].map((digit) => digitMap.get(digit) ?? digit).join("");
}

function underThousand(value: number): string {
  const result: string[] = [];
  if (value >= 100) {
    result.push(hundreds[Math.floor(value / 100)]!);
    value %= 100;
  }
  if (value >= 20) {
    result.push(tens[Math.floor(value / 10)]!);
    value %= 10;
  }
  if (value > 0) result.push(underTwenty[value]!);
  return result.join(" و ");
}

/** Natural Persian cardinal form, bounded to 15 digits. */
function numberWords(raw: string): string | null {
  const value = asciiDigits(raw);
  if (!/^\d{1,15}$/u.test(value)) return null;
  let remaining = BigInt(value);
  if (remaining === 0n) return "صفر";
  const groups: number[] = [];
  while (remaining > 0n) {
    groups.push(Number(remaining % 1000n));
    remaining /= 1000n;
  }
  const result: string[] = [];
  for (let index = groups.length - 1; index >= 0; index--) {
    const group = groups[index]!;
    if (!group) continue;
    if (index === 1 && group === 1) result.push("هزار");
    else result.push([underThousand(group), scales[index]!].filter(Boolean).join(" "));
  }
  return result.join(" و ");
}

const sports = ["ورزش", "مسابقه", "میدان", "کشتی‌گیر", "کشتیگیر", "قهرمانی", "زورخانه", "مدال"];
const maritime = ["دریا", "بندر", "مسافربری", "غرق", "کشتی‌رانی", "کشتیبانی", "ناو", "قایق", "اقیانوس"];
const affectionMonth = ["ماه", "پاییز", "محبت", "دوستی", "عاطفه", "تقویم", "شمسی", "سال", "فروردین", "آبان"];
const officialSeal = ["رسمی", "نماز", "امضا", "اداری", "مکاتبه", "دفتر", "تمبر", "مهرنامه"];
const earth = ["خاک", "باران", "باتلاق", "زمین", "گِل‌آلود", "رس", "گودال"];
const flower = ["شاخه", "باغچه", "زیبا", "فوتبال", "لاله", "گلبرگ", "شکوفه", "گلدان"];
const countSix = ["عدد", "دانگ", "شش‌تا", "شش عدد", "شماره"];
const lung = ["ریه", "تنفس", "اندام", "نفس", "قفسه", "برونش"];


/** Common isolated English tech terms pronounced colloquially by Persian TTS. */
const persianTechnicalTerms = new Map<string, string>([
  ["cpu", "سی‌پی‌یو"], ["wi-fi", "وای‌فای"], ["wifi", "وای‌فای"],
  ["ram", "رَم"], ["bluetooth", "بلوتوث"], ["meeting", "میتینگ"],
  ["team", "تیم"], ["update", "آپدیت"], ["online", "آنلاین"],
  ["offline", "آفلاین"], ["android", "اندروید"], ["app", "اپ"],
  ["settings", "ستینگز"],
  ["busy", "بیزی"], ["coffee", "کافی"], ["relax", "ریلکس"],
  ["plan", "پلن"], ["ok", "اوکی"], ["okay", "اوکی"],
  ["call", "کال"], ["chat", "چت"], ["free", "فری"],
  ["full", "فول"], ["mood", "مود"], ["vibe", "وایب"],
  ["cool", "کول"], ["fun", "فان"], ["text", "تکست"],
  ["voice", "ویس"], ["task", "تسک"], ["project", "پروژه"],
  ["check", "چک"], ["link", "لینک"], ["sorry", "ساری"],
  ["thanks", "تنکس"], ["like", "لایک"], ["story", "استوری"],
  ["post", "پست"], ["page", "پیج"], ["save", "سیو"],
  ["safe", "سیف"], ["edit", "ادیت"], ["reset", "ریست"],
  ["charge", "شارژ"], ["work", "ورک"], ["home", "هوم"],
  ["cancel", "کنسل"], ["party", "پارتی"], ["weekend", "ویکند"],
  ["time", "تایم"], ["music", "موزیک"], ["level", "لول"],
  ["base", "بیس"], ["trend", "ترند"], ["gift", "گیفت"],
  ["cute", "کیوت"], ["focus", "فوکوس"], ["normal", "نرمال"],
  ["fix", "فیکس"], ["lock", "لاک"], ["pack", "پک"],
  ["deadline", "ددلاین"], ["report", "ریپورت"], ["target", "تارگت"],
  ["manager", "منیجر"], ["office", "آفیس"],
  ["presentation", "پرزنتیشن"], ["feedback", "فیدبک"],
  ["server", "سرور"], ["data", "دیتا"], ["code", "کد"],
  ["bug", "باگ"], ["test", "تست"], ["file", "فایل"],
  ["download", "دانلود"], ["upload", "آپلود"], ["login", "لاین"],
  ["logout", "لاگ‌اوت"], ["system", "سیستم"], ["backup", "بکاپ"],
]);

/**
 * Transliterate only short, wholly recognized Latin technical runs at the transient
 * Persian TTS boundary. Longer English phrases are kept intact for the English voice.
 */
export function normalizeEnglishTechnicalTermsForPersianTts(input: string): string {
  const word = "[A-Za-z][A-Za-z0-9]*(?:[-'][A-Za-z0-9]+)*";
  // Underscores are also Markdown emphasis delimiters (`__Bluetooth__`), so do not
  // treat them as word characters at these boundaries. Keep `i` for mixed-case terms.
  const run = new RegExp(`(?<![\\p{L}\\p{N}\\u200C])${word}(?:\\s+${word})*(?![\\p{L}\\p{N}\\u200C])`, "giu");
  return (input ?? "").replace(run, (phrase) => {
    const words = phrase.split(/\s+/u);
    if (words.length >= 3) return phrase;
    const phonetics = words.map((value) => persianTechnicalTerms.get(value.toLocaleLowerCase("en-US")));
    return phonetics.every((value): value is string => value !== undefined)
      ? phonetics.join(" ")
      : phrase;
  });
}

function contextualChoice(text: string, start: number, end: number, groups: string[][]): number {
  const before = text.slice(0, start).match(/[\p{L}\p{M}‌]+/gu) ?? [];
  const after = text.slice(end).match(/[\p{L}\p{M}‌]+/gu) ?? [];
  // Only the three neighboring tokens on either side count as context (local bigram/trigram window).
  const words = [...before.slice(-3), ...after.slice(0, 3)]
    .map((word) => word.toLocaleLowerCase("fa-IR"));
  const matches = groups.map((group) => group.some((cue) =>
    words.some((word) => word === cue || word.includes(cue)),
  ));
  // Conflicting nearby meanings are ambiguous: leave the original spelling untouched.
  const selected = matches.flatMap((match, index) => match ? [index] : []);
  return selected.length === 1 ? selected[0]! : -1;
}

function normalizeHomographs(text: string): string {
  const rules: Array<{ pattern: RegExp; choices: string[][]; forms: [string, string] }> = [
    { pattern: /ک[ُِ]?ش[ُِ]?ت[ُِ]?ی/gu, choices: [sports, maritime], forms: ["کُشتی", "کِشتی"] },
    { pattern: /م[ُِ]?ه[ُِ]?ر/gu, choices: [affectionMonth, officialSeal], forms: ["مِهر", "مُهر"] },
    { pattern: /گ[ُِ]?ل/gu, choices: [earth, flower], forms: ["گِل", "گُل"] },
    { pattern: /ش[ُِ]?ش/gu, choices: [countSix, lung], forms: ["شِش", "شُش"] },
  ];
  let output = text;
  for (const rule of rules) {
    output = output.replace(rule.pattern, (word, offset: number, source: string) => {
      const choice = contextualChoice(source, offset, offset + word.length, rule.choices);
      return choice < 0 ? word : rule.forms[choice]!;
    });
  }
  return output;
}

function numberAndTimeWords(text: string): string {
  let value = text.replace(
    new RegExp(`(?<![\\p{L}\\p{N}])([${DIGITS}]{1,2}):([${DIGITS}]{2})(?![\\p{L}\\p{N}])`, "gu"),
    (whole, rawHour: string, rawMinute: string) => {
      const hour = Number(asciiDigits(rawHour));
      const minute = Number(asciiDigits(rawMinute));
      if (hour > 23 || minute > 59) return whole;
      const hourWords = numberWords(rawHour)!;
      if (minute === 30 && hour > 0 && hour <= 12) return `${hourWords} و نیم`;
      return minute === 0 ? `${hourWords}` : `${hourWords} و ${numberWords(rawMinute)} دقیقه`;
    },
  );
  value = value.replace(new RegExp(`(?<![\\p{L}\\p{N}])([${DIGITS}]{1,15})٪`, "gu"), (_whole, digits: string) => `${numberWords(digits) ?? digits} درصد`);
  value = value.replace(new RegExp(`(?<![\\p{L}\\p{N}])([${DIGITS}]{1,15})%`, "gu"), (_whole, digits: string) => `${numberWords(digits) ?? digits} درصد`);
  value = value.replace(new RegExp(`(?<![\\p{L}\\p{N}])([${DIGITS}]+)[.,٫]([${DIGITS}]+)(?![\\p{L}\\p{N}])`, "gu"), (_whole, integer: string, fraction: string) => {
    const whole = numberWords(integer);
    return whole ? `${whole} ممیز ${[...asciiDigits(fraction)].map((digit) => digitWords[Number(digit)]!).join(" ")}` : _whole;
  });
  // Calendar years are cardinals. Other unpunctuated 4+ digit runs are verification/phone codes.
  value = value.replace(new RegExp(`(?<![\\p{L}\\p{N}])([${DIGITS}]{4,15})(?![\\p{L}\\p{N}])`, "gu"), (whole, digits: string) => {
    const n = Number(asciiDigits(digits));
    return n >= 1300 && n <= 1500 || n >= 1900 && n <= 2100
      ? numberWords(digits) ?? whole
      : [...asciiDigits(digits)].map((digit) => digitWords[Number(digit)]!).join(" ");
  });
  return value.replace(new RegExp(`(?<![\\p{L}\\p{N}])([${DIGITS}]{1,3}|[${DIGITS}]{5,15})(?![\\p{L}\\p{N}])`, "gu"), (whole, digits: string) => numberWords(digits) ?? whole);
}

function normalizeSpacing(text: string): string {
  return text
    .replace(/,{1,}/gu, "،")
    .replace(/،{2,}/gu, "،")
    .replace(/\.{2,}/gu, ".")
    .replace(/([!?؟])\1+/gu, "$1")
    .replace(/(^|[^\p{L}])می\s+([\p{Script=Arabic}])/gu, "$1می‌$2")
    .replace(/([\p{Script=Arabic}]{2,})\s+(ها|های|تر|ترین)(?=$|[^\p{L}])/gu, "$1‌$2")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/\s+([،؛؟!])/gu, "$1")
    .replace(/([،؛؟!])(?=\S)/gu, "$1 ");
}

/**
 * Return an ephemeral pronunciation-friendly copy for TTS only. The optional `enabled`
 * argument makes the kill switch directly testable; production callers use the export.
 */
export function normalizeForTts(input: string, enabled = ENABLE_PRONUNCIATION_NORMALIZER): string {
  if (!enabled || !ENABLE_PRONUNCIATION_NORMALIZER) return input;
  const text = input ?? "";
  return normalizeSpacing(numberAndTimeWords(normalizeHomographs(text)));
}
