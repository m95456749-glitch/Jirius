/**
 * Jirius's language — Persian by default, English available.
 *
 * This is the single source of truth for the UI/assistant language. The stored config
 * carries it (`language`), the brain reads it through `BrainConfig`, and the UI reads it
 * through `src/i18n.js`. Keeping the type here means `tsc` checks every use.
 */

export type AppLanguage = "fa" | "en";

/** Jirius is a Persian edition: an absent or unknown value is Persian, never English. */
export const DEFAULT_LANGUAGE: AppLanguage = "fa";

export interface LanguageOption {
  id: AppLanguage;
  /** The name in English, for a picker that may itself be in either language. */
  label: string;
  /** The name in its own language. */
  native: string;
}

export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { id: "fa", label: "Persian", native: "فارسی" },
  { id: "en", label: "English", native: "English" },
];

/** Anything that isn't exactly "en" is Persian (legacy installs have no value at all). */
export function normalizeLanguage(raw: unknown): AppLanguage {
  return raw === "en" ? "en" : "fa";
}

/** The language from a stored config record, defaulting to Persian. */
export function languageFromStored(stored: { language?: unknown } | undefined | null): AppLanguage {
  return normalizeLanguage(stored?.language);
}

/** The BCP-47 tag the speech services expect for this language. */
export function speechLanguageTag(language: AppLanguage): string {
  return language === "en" ? "en-US" : "fa-IR";
}

/** The ISO 639-1 code Groq's Whisper expects. */
export function whisperLanguageCode(language: AppLanguage): string {
  return language === "en" ? "en" : "fa";
}
