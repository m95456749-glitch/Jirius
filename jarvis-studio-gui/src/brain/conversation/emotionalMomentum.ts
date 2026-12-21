import { detectEmotion } from "./companion";

export type ConversationalMood = "playful" | "empathic" | "serious" | "contemplative" | "neutral";
const SOMBER = /غمگین|غم|ناراحت|فوت کرد|از دست دادم|تنهام|دلتنگ|افسرده|sad|grief|died|bereavement|hurt|scared|نگران|اضطراب|emergency|urgent|فوری/iu;
const SERIOUS = /جدی|حقیقت|دقیقاً|تحلیل|تصمیم|قانون|پزشک|دارو|serious|medical|legal|analyze/iu;

/** Session-local mood memory. Somber/serious input always overrides playful carry-over. */
export class EmotionalMomentumManager {
  private current: ConversationalMood = "neutral";
  get mood(): ConversationalMood { return this.current; }

  observeUser(text: string): ConversationalMood {
    if (SOMBER.test(text)) this.current = "empathic";
    else if (SERIOUS.test(text)) this.current = "serious";
    else {
      const emotion = detectEmotion(text).emotion;
      if (emotion === "happy") this.current = "playful";
      else if (this.current === "neutral") this.current = "contemplative";
      // Warm/playful momentum intentionally persists through neutral follow-ups.
    }
    return this.current;
  }

  observeAssistant(text: string): ConversationalMood {
    if (SOMBER.test(text)) this.current = "empathic";
    else if (SERIOUS.test(text)) this.current = "serious";
    else if (/\[chuckle\]|\b(?:haha|hehe)\b|خنده/iu.test(text) && this.current !== "empathic") this.current = "playful";
    return this.current;
  }

  reset(): void { this.current = "neutral"; }
}

export const emotionalMomentum = new EmotionalMomentumManager();
