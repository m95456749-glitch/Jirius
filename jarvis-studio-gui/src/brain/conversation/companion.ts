/**
 * Human-like conversational layer for the Persian companion ("رفیق").
 *
 * Mirrors the native Kotlin `EmotionSignal.kt` + `ProsodyProfile.kt` (which drive
 * Edge-TTS SSML prosody and the native turn-taking) so the JS brain and the native
 * pipeline agree on what the user is feeling and what the companion should remember.
 * Pure functions, no I/O — easy to unit test and safe to call on any thread.
 *
 * The emotional reading feeds:
 *   1. the per-request prompt note (warmth/empathy/brevity cues), and
 *   2. the Edge-TTS prosody (rate/pitch) — via the native `emotion` field the webspeech
 *      bridge forwards on the speak/stream calls, so `fa-IR-DilaraNeural` is still the
 *      one and only Persian voice and is modulated, never replaced.
 */

export type Emotion = "neutral" | "sad" | "happy" | "angry" | "anxious" | "focused";

export interface EmotionReading {
  emotion: Emotion;
  /** 0..1, how strongly the wording reads. */
  intensity: number;
  /** True for a bare greeting/thanks/yes-no: the user wants a short reply. */
  brevity: boolean;
}

/** Persian + English emotion lexicon (normalized Persian text). Weights: 3 strong, 2, 1 weak. */
const LEXICON: Record<Exclude<Emotion, "neutral">, Record<string, number>> = {
  sad: {
    "غمگین": 3, "غم": 2, "ناراحت": 3, "ناراحتم": 3, "دلگیر": 2, "افسرده": 3,
    "خسته ام": 2, "خسته‌ام": 2, "خستم": 2, "دلم گرفته": 3, "دلم شکسته": 3,
    "گریه": 3, "تنهام": 2, "دلتنگ": 3, "دلتنگم": 3, "از دست دادم": 3, "فوت کرد": 3,
    "سختمه": 2, "کم آوردم": 2, "ناامید": 3, "ناامیدم": 3, "مریضم": 1,
  },
  happy: {
    "خوشحال": 3, "خوشحالم": 3, "عالیه": 2, "عالی": 2, "هیجان زده": 3, "هیجان‌زده": 3,
    "ذوق": 2, "ذوق‌زده": 3, "شاد": 2, "شادم": 3, "خوشبختم": 3, "موفق شدم": 3,
    "قبول شدم": 3, "برنده شدم": 3, "تبریک": 1, "مرسی": 1, "ممنون": 1, "چه عالی": 2,
    "awesome": 2, "happy": 2, "excited": 3, "congrats": 2,
  },
  angry: {
    "عصبانی": 3, "عصبانی ام": 3, "عصبانی‌ام": 3, "خشمگین": 3, "عصبی": 2, "کلافه": 2,
    "کلافه ام": 3, "اعصابم خرد": 3, "دیوونه شدم": 2, "قاطی کردم": 2, "مزخرف": 2,
    "حرص": 2, "متنفرم": 3, "نفرت": 2, "angry": 2, "furious": 3, "annoyed": 1,
  },
  anxious: {
    "نگران": 3, "نگرانم": 3, "استرس": 3, "اضطراب": 3, "می ترسم": 2, "می‌ترسم": 2,
    "ترسیدم": 2, "دلشوره": 3, "باید چه کنم": 2, "چه کنم": 1, "وحشت": 2,
    "panic": 2, "worried": 2, "anxious": 3, "nervous": 2,
  },
  focused: {
    "فوری": 2, "اضطراری": 2, "عجله": 2, "زودتر": 1, "تمرکز": 2, "سریع": 1,
    "asap": 2, "urgent": 2, "focus": 1, "quickly": 1,
  },
};

const GREETINGS = new Set([
  "سلام", "سلام علیکم", "درود", "صبح بخیر", "شب بخیر", "شب خوش", "خوبی",
  "چطوری", "چه خبر", "مرسی", "ممنون", "قربونت", "دمت گرم", "خداحافظ",
  "خدا نگهدار", "hi", "hello", "thanks", "bye",
]);

const NEGATORS = ["نه ", "نیست", "نبود", "نشدم", "ندارم", "نمی", "بدون"];
const EXCLAIM = /[!؟]{2,}|!+$/;

/** Arabic → Persian letter folding, ZWNJ/diacritic removal, lowercase, whitespace collapse. */
export function normalizePersian(text: string): string {
  return text
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\u200C/g, " ")
    .replace(/[\u202B\u202C]/g, " ")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Read one utterance. The winning lexicon score (capped 0..1) is the intensity. */
export function detectEmotion(text: string): EmotionReading {
  const normalized = normalizePersian(text);
  if (!normalized) return { emotion: "neutral", intensity: 0, brevity: false };
  const negated = NEGATORS.some((word) => normalized.includes(word));
  let bestEmotion: Emotion = "neutral";
  let bestScore = 0;
  for (const [emotion, lexicon] of Object.entries(LEXICON) as [Exclude<Emotion, "neutral">, Record<string, number>][]) {
    let score = 0;
    for (const [term, weight] of Object.entries(lexicon)) {
      if (normalized.includes(normalizePersian(term))) score += weight;
    }
    // A negation word cancels a detected emotion ("عصبانی نیستم").
    const adjusted = negated ? 0 : score;
    if (adjusted > bestScore) {
      bestScore = adjusted;
      bestEmotion = emotion;
    }
  }
  if (bestEmotion === "happy" && EXCLAIM.test(text)) bestScore += 1;
  return {
    emotion: bestEmotion,
    intensity: Math.max(0, Math.min(1, bestScore / 4)),
    brevity: isBriefUtterance(normalized),
  };
}

function isBriefUtterance(normalized: string): boolean {
  const words = normalized.split(" ").filter(Boolean);
  if (!words.length || words.length > 6) return false;
  const bare = normalized.replace(/[!.?؟،,;:]/g, "").trim();
  if (GREETINGS.has(bare)) return true;
  return words.length <= 3;
}

export function emotionLabel(emotion: Emotion): string {
  switch (emotion) {
    case "sad": return "غمگین";
    case "happy": return "شاد";
    case "angry": return "عصابی";
    case "anxious": return "نگران";
    case "focused": return "متمرکز";
    default: return "عادی";
  }
}

/**
 * The compact conversational cue appended to a spoken turn's request note. Returns ""
 * for a plain neutral turn so ordinary typed requests are byte-identical to before.
 */
export function companionPromptNote(reading: EmotionReading): string {
  if (reading.emotion === "neutral" && !reading.brevity) return "";
  const lines = [
    "CONVERSATIONAL CUE",
    `The user's last words read as: ${emotionLabel(reading.emotion)}.`,
  ];
  if (reading.emotion === "sad")
    lines.push("Respond with warmth and steadiness: acknowledge the feeling in one natural phrase, do not perform sympathy, do not ask more than one gentle question, and keep it short.");
  if (reading.emotion === "happy")
    lines.push("Match the lift: a short, bright, genuine reaction first, then the useful answer.");
  if (reading.emotion === "angry")
    lines.push("Stay calm and respectful, never mirror irritation; give the fix directly and briefly.");
  if (reading.emotion === "anxious")
    lines.push("Reassure plainly, lead with the next concrete step, and avoid alarming or vague wording.");
  if (reading.brevity)
    lines.push("The user said something brief: answer in one short natural sentence.");
  return lines.join("\n");
}

/** Edge-TTS prosody for one emotion — the same table as the native ProsodyProfile. */
export interface Prosody { rate: string; pitch: string; volume: string; }

export const PROSODY: Record<Emotion, Prosody> = {
  neutral: { rate: "+6%", pitch: "+0Hz", volume: "+0%" },
  sad: { rate: "-6%", pitch: "-5Hz", volume: "-4%" },
  happy: { rate: "+10%", pitch: "+6Hz", volume: "+4%" },
  angry: { rate: "-2%", pitch: "-3Hz", volume: "+0%" },
  anxious: { rate: "-4%", pitch: "-2Hz", volume: "+0%" },
  focused: { rate: "+8%", pitch: "+0Hz", volume: "+0%" },
};

/** The prosody for a reading; a brief neutral greeting gets the brisker baseline. */
export function prosodyFor(reading: EmotionReading): Prosody {
  if (reading.emotion === "neutral" && reading.brevity)
    return { rate: "+8%", pitch: "+2Hz", volume: "+0%" };
  return PROSODY[reading.emotion];
}
