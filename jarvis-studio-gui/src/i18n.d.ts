/* Type declarations for the plain-JS i18n module (src/i18n.js), so the TypeScript brain can
 * import it under `strict`. The implementation is unchecked by tsc; keep this in sync. */
import type { AppLanguage } from "./brain/language";

export function getLanguage(): AppLanguage;
export function setLanguage(lang: unknown): void;
export function onLanguageChange(fn: (lang: AppLanguage) => void): () => void;
export function registerStrings(lang: string, table: Record<string, string>): void;
export function t(source: string, vars?: Record<string, unknown>): string;
export function useLanguage(): AppLanguage;
