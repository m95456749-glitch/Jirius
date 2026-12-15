/**
 * Persian direct commands — the fast, no-model path.
 *
 * The Rust core reads commands as English words (`language/direct_commands/`). Rather than
 * forking that matcher, a Persian request is translated to the English command it means and
 * handed to the same core, so there is still exactly one execution path. Anything this module
 * doesn't recognise is returned untouched and the model answers it — a loose match must never
 * run the wrong thing.
 *
 * Coverage is deliberately conservative: the everyday switches, timer, alarm, volume, clock,
 * lock and app-opening. Names (contacts, free-form apps) stay with the model.
 */

import type { ToolCall } from "./types";

/** Persian → English units the core's timer reads. */
const UNITS: Record<string, string> = {
  ثانیه: "second",
  ثانیه‌ها: "seconds",
  دقیقه: "minute",
  دقیقه‌ها: "minutes",
  ساعت: "hour",
  ساعت‌ها: "hours",
};

/** Persian → English halves of the day the core's alarm reads. */
const HALVES: Record<string, string> = {
  صبح: "in the morning",
  قصبح: "in the morning",
  عصر: "in the afternoon",
  شب: "at night",
  ام: "at night",
};

/** Common Persian app names → the label Android actually has. */
const APPS: Record<string, string> = {
  یوتیوب: "youtube",
  اینستاگرام: "instagram",
  واتساپ: "whatsapp",
  تلگرام: "telegram",
  ایمیل: "gmail",
  جیمیل: "gmail",
  گوگل: "google",
  تقویم: "calendar",
  ساعت: "clock",
  دوربین: "camera",
  گالری: "gallery",
  موسیقی: "youtube music",
  موزیک: "youtube music",
  نتفلیکس: "netflix",
  اسپاتیفای: "spotify",
  اسپاتیفی: "spotify",
  چت: "chat",
  تنظیمات: "settings",
  تلفن: "phone",
  پیام‌ها: "messages",
  پیامها: "messages",
  کروم: "chrome",
  فایل: "files",
  فایل‌ها: "files",
  فایلها: "files",
  نقشه: "maps",
  ماشین‌حساب: "calculator",
  ماشینحساب: "calculator",
  مخاطبین: "contacts",
  استور: "play store",
  پلی‌استور: "play store",
  پلیاستور: "play store",
};

function unit(fa: string): string {
  return UNITS[fa] ?? "minute";
}

function half(fa: string): string {
  return HALVES[fa] ?? "";
}

function app(fa: string): string {
  return APPS[fa] ?? fa;
}

/** Lowercase, Latin digits, Persian forms of Arabic letters, no diacritics, single spaces. */
function fold(text: string): string {
  return text
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/‌/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface Rule {
  re: RegExp;
  to: (m: RegExpMatchArray) => string;
}

/** One Persian request → the English command, or null when this module doesn't read it. */
const RULES: Rule[] = [
  // ── flashlight ──
  {
    re: /^(?:لطفا\s+)?(?:چراغ(?:\s*قوه)?|نور|فلش)\s*(?:(?:را|رو)\s+)?(?:روشن|فعال)\s*(?:کن|کنید|شود)?$/,
    to: () => "turn on the flashlight",
  },
  {
    re: /^(?:لطفا\s+)?(?:چراغ(?:\s*قوه)?|نور|فلش)\s*(?:(?:را|رو)\s+)?(?:خاموش|غیر\s*فعال)\s*(?:کن|کنید|شود)?$/,
    to: () => "turn off the flashlight",
  },
  {
    re: /^(?:روشن|فعال)\s*(?:کن|کنید)\s*(?:چراغ(?:\s*قوه)?|نور|فلش)(?:\s+رو)?$/,
    to: () => "turn on the flashlight",
  },
  {
    re: /^(?:خاموش|غیر\s*فعال)\s*(?:کن|کنید)\s*(?:چراغ(?:\s*قوه)?|نور|فلش)(?:\s+رو)?$/,
    to: () => "turn off the flashlight",
  },

  {
    re: /^(?:لطفا\s+)?(?:چراغ\s*قوه|فلش)\s*(?:(?:را|رو)\s+)?بزن$/,
    to: () => "turn on the flashlight",
  },

  // ── do not disturb / silent ──
  {
    re: /^(?:لطفا\s+)?(?:مزاحمت|دی\s*ان\s*دی)\s*(?:را\s+)?روشن\s*(?:کن|کنید|شود)?$/,
    to: () => "turn on dnd",
  },
  {
    re: /^(?:لطفا\s+)?(?:مزاحمت|دی\s*ان\s*دی)\s*(?:را\s+)?خاموش\s*(?:کن|کنید|شود)?$/,
    to: () => "turn off dnd",
  },
  {
    re: /^(?:لطفا\s+)?حالت\s*سکوت\s*(?:را\s+)?روشن\s*(?:کن|کنید|شود)?$/,
    to: () => "turn on silent mode",
  },
  {
    re: /^(?:لطفا\s+)?حالت\s*سکوت\s*(?:را\s+)?خاموش\s*(?:کن|کنید|شود)?$/,
    to: () => "turn off silent mode",
  },

  // ── lock ──
  {
    re: /^(?:لطفا\s+)?(?:گوشی|تلفن|موبایل|صفحه)\s*(?:(?:را|رو)\s+)?قفل\s*(?:کن|کنید)?$/,
    to: () => "lock the phone",
  },

  // ── volume ──
  {
    re: /^(?:لطفا\s+)?(?:صدا|ولیوم|بلندی)\s*(?:(?:را|رو)\s+)?(?:روی\s*)?(\d{1,3})\s*(?:درصد|٪)?\s*(?:کن)?$/,
    to: (m) => `set volume to ${m[1]}`,
  },
  {
    re: /^(?:لطفا\s+)?(?:صدا|ولیوم)\s*(?:(?:را|رو)\s+)?(?:بالا|زیاد|بلند)\s*(?:کن|کنید)?$/,
    to: () => "turn the volume up",
  },
  {
    re: /^(?:لطفا\s+)?(?:صدا|ولیوم)\s*(?:(?:را|رو)\s+)?(?:پایین|کم|آرام)\s*(?:کن|کنید)?$/,
    to: () => "turn the volume down",
  },

  // ── timer ──
  {
    re: /^(?:لطفا\s+)?(?:زمان\s*سنج|تایمر|شمارش\s*معکوس)\s*(?:را\s*)?(?:ست\s*کن|بذار|بزن|شروع\s*کن|تنظیم\s*کن)?\s*(?:برای\s*)?(\d+)\s*(ثانیه|ثانیه‌ها|دقیقه|دقیقه‌ها|ساعت|ساعت‌ها)$/,
    to: (m) => `set a timer for ${m[1]} ${unit(m[2])}`,
  },
  {
    re: /^(\d+)\s*(ثانیه|ثانیه‌ها|دقیقه|دقیقه‌ها|ساعت|ساعت‌ها)\s*(?:زمان\s*سنج|تایمر)$/,
    to: (m) => `set a timer for ${m[1]} ${unit(m[2])}`,
  },

  // ── alarm ──
  {
    re: /^(?:لطفا\s+)?(?:هشدار|آلارم|بیدار)\s*(?:را\s*)?(?:ست\s*کن|بذار|بزن|تنظیم\s*کن)?\s*(?:برای\s*)?(?:ساعت\s+)?(\d{1,2})(?::|\.)?(\d{2})?\s*(صبح|قصبح|عصر|شب|ام)?$/,
    to: (m) => {
      const minute = m[2] ? `:${m[2]}` : "";
      const halfDay = m[3] ? ` ${half(m[3])}` : "";
      return `set an alarm for ${m[1]}${minute}${halfDay}`;
    },
  },

  // ── clock / date ──
  {
    re: /^(?:ساعت\s*چنده|ساعت\s*چند|ساعت)[\?؟]?$/,
    to: () => "what time is it",
  },
  {
    re: /^(?:تاریخ\s*چیه|تاریخ\s*چنده|امروز\s*چندمه|روز\s*چیه|چه\s*روزی)[\?؟]?$/,
    to: () => "what's the date",
  },

  // ── open an app ──
  {
    re: /^(?:لطفا\s+)?(?:باز\s*کن|بازکن|اجرا\s*کن|شروع\s*کن|بالا\s*بیاور)\s+(.+)$/,
    to: (m) => `open ${app(m[1].replace(/(?:را|رو)\s*$/, "").trim())}`,
  },
  {
    re: /^(.+?)\s*(?:را\s+)?(?:باز\s*کن|بازکن|اجرا\s*کن|شروع\s*کن)$/,
    to: (m) => `open ${app(m[1].replace(/^(?:برنامه|اپلیکیشن|اپ)\s+/, "").replace(/\s+(?:را|رو)$/, "").trim())}`,
  },
];

function matchSingle(folded: string): string | null {
  if (!folded) return null;
  for (const rule of RULES) {
    const m = folded.match(rule.re);
    if (m) return rule.to(m);
  }
  return null;
}

/** Exact relative-brightness requests: read/adjust the real device value, never
 * invent an absolute percentage. Negations/conditionals and chains stay with the model. */
export function persianDeviceCommand(text: string): ToolCall | undefined {
  const request = fold(text).replace(/[.!؟?]+$/u, "").trim().replace(/^(?:نکس|نکست|nex)[،,]?\s+/u, "");
  const volume = request.match(/^(?:لطفا\s+)?(?:(?:صداتو|صدات|صدای خودت|صدا|ولیوم)(?:\s+(?:را|رو))?\s+(کم|آروم|آرام|زیاد|بلند)(?:تر)?\s*کن|(?:کم|آروم|آرام|زیاد|بلند)تر\s+بگو)$/);
  if (volume) {
    const down = /(?:کم|آروم|آرام)/.test(request);
    return { id: "persian-volume", name: "device_control", args: { action: down ? "volume_down" : "volume_up", value: 1 } };
  }
  const match = fold(text).match(/^(?:لطفا\s+)?(?:نور|روشنایی)\s*(?:صفحه|نمایشگر)\s*(?:(?:را|رو)\s+)?(کم|زیاد)\s*کن$/);
  if (!match) return undefined;
  return { id: "persian-brightness", name: "device_control", args: { action: match[1] === "کم" ? "brightness_down" : "brightness_up", value: 10 } };
}

/** Persian joiners, so "چراغ روشن کن و زمان‌سنج ۵ دقیقه" can become one chain. */
const FA_JOIN = /\s*(?:،|,|؛|\s+و\s+|\s+بعد\s+|\s+سپس\s+|\s+همچنین\s+)\s*/;

/**
 * The English form of a Persian direct command, or the original text when this module doesn't
 * read it (the model then answers). English input is returned unchanged, so the core's own
 * matcher still sees it.
 */
export function persianToEnglishCommand(text: string): string {
  const original = (text ?? "").trim();
  if (!original) return original;
  const folded = fold(original);
  if (!folded) return original;

  const parts = folded.split(FA_JOIN).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    const translated = parts.map(matchSingle);
    // Every part must be a command; one the model should have keeps the whole request.
    if (translated.some((t) => t === null)) return original;
    return translated.join(" and ");
  }
  return matchSingle(folded) ?? original;
}
