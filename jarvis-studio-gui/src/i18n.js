/* Jirius UI language — Persian by default, English available.
 *
 * `t(source, vars)` translates an English source string. The source is the key, so the
 * dictionary only ever holds Persian and an untranslated string still renders its English
 * (translation is gradual, never a hole). Components call `t` during render and read
 * `useLanguage`, so changing the language re-renders them.
 *
 * The language itself comes from the stored config (`brain/language.ts`) and is pushed in
 * at startup by App.jsx. Nothing here persists anything.
 */
import { useEffect, useState } from "react";
import { DEFAULT_LANGUAGE, normalizeLanguage } from "./brain/language";

const TABLES = { fa: {}, en: {} };
let current = DEFAULT_LANGUAGE;
const listeners = new Set();

export function getLanguage() {
  return current;
}

/** Switch the UI language. Notifies even when unchanged, so a late subscriber catches up. */
export function setLanguage(lang) {
  const next = normalizeLanguage(lang);
  current = next;
  listeners.forEach((fn) => fn(current));
}

export function onLanguageChange(fn) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Register one language's strings. English is the source, so only Persian is registered. */
export function registerStrings(lang, table) {
  if (!Object.prototype.hasOwnProperty.call(TABLES, lang)) TABLES[lang] = {};
  Object.assign(TABLES[lang], table || {});
}

function interpolate(text, vars) {
  if (!vars) return text;
  let out = text;
  for (const [key, value] of Object.entries(vars)) {
    out = out.split(`{${key}}`).join(String(value));
  }
  return out;
}

/**
 * The string to show for an English source. In English it is the source itself; in
 * Persian it is the registered translation, or the source when none is registered yet.
 * `vars` fills `{name}` placeholders in either.
 */
export function t(source, vars) {
  const key = typeof source === "string" ? source : String(source ?? "");
  const translated = current !== "en" ? TABLES[current]?.[key] : undefined;
  return interpolate(translated ?? key, vars);
}

/** React binding: the current language, re-rendering on a change. */
export function useLanguage() {
  const [lang, setLang] = useState(current);
  useEffect(() => onLanguageChange(setLang), []);
  return lang;
}
