import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../tools/httpClient";

/** Separate, purpose-bound permission for sending assistant reply text to Gemini TTS. */
const SECRET_NAME = "geminiTtsConsent";
const CONSENT_VERSION = "gemini-tts-transcript-v1";
export const GEMINI_TTS_SETTINGS_CHANGED = "arvo-gemini-tts-settings-changed";

type SecretResult = { ok?: boolean; present?: boolean; value?: string; summary?: string };
let changing = 0;
const unconfirmedWrites = new Set<string>();
const active = new Set<AbortController>();

async function readStrict(): Promise<string | null> {
  if (!inTauri())
    throw new Error("Secure Gemini TTS consent is available only in the Android app.");
  const result = (await invoke("plugin:phone|config_secret_get", {
    name: SECRET_NAME,
  })) as SecretResult;
  if (result?.ok !== true) throw new Error(result?.summary || "Secure consent could not be read.");
  if (result.present === false) return null;
  if (result.present !== true || typeof result.value !== "string") {
    throw new Error("Invalid Gemini TTS consent response.");
  }
  return result.value;
}

/** Strict read for Settings, where an unknown state must be shown as an error. */
export async function loadGeminiTtsConsent(): Promise<boolean> {
  return (await readStrict()) === CONSENT_VERSION;
}

/** Runtime authorization fails closed; unreadable secure storage is not consent. */
export async function hasGeminiTtsConsent(): Promise<boolean> {
  try {
    if (changing || unconfirmedWrites.has(SECRET_NAME)) return false;
    return (
      (await readStrict()) === CONSENT_VERSION && !changing && !unconfirmedWrites.has(SECRET_NAME)
    );
  } catch {
    return false;
  }
}

/** Called only by the explicit Settings control. Consent is encrypted in Android Keystore. */
export async function setGeminiTtsConsent(granted: boolean): Promise<void> {
  if (!inTauri()) throw new Error("Gemini TTS consent can only be saved in the Android app.");
  if (changing) throw new Error("Another audio privacy change is still being saved.");
  changing++;
  unconfirmedWrites.add(SECRET_NAME);
  for (const controller of active) controller.abort();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(GEMINI_TTS_SETTINGS_CHANGED));
  try {
    const result = (await invoke(
      granted ? "plugin:phone|config_secret_set" : "plugin:phone|config_secret_delete",
      granted ? { name: SECRET_NAME, value: CONSENT_VERSION } : { name: SECRET_NAME },
    )) as SecretResult;
    if (result?.ok !== true)
      throw new Error(result?.summary || "Could not save Gemini TTS consent securely.");
    unconfirmedWrites.delete(SECRET_NAME);
  } finally {
    changing--;
    if (typeof window !== "undefined") window.dispatchEvent(new Event(GEMINI_TTS_SETTINGS_CHANGED));
  }
}

async function requireConsent(): Promise<void> {
  if (
    changing ||
    unconfirmedWrites.size ||
    !(await hasGeminiTtsConsent()) ||
    changing ||
    unconfirmedWrites.size
  ) {
    throw new Error(
      "ارسال متن پاسخ به Gemini برای ساخت صدا به اجازهٔ جداگانه در تنظیمات صدا نیاز دارد. Sending reply text to Gemini for speech requires separate consent in Settings → Voice.",
    );
  }
}

/** Register before the secure read; revocation aborts both synthesis and active playback. */
export async function withGeminiTtsAuthorization<T>(
  signal: AbortSignal | undefined,
  work: (authorizedSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel);
  if (signal?.aborted || changing || unconfirmedWrites.size) controller.abort();
  active.add(controller);
  try {
    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    await requireConsent();
    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const result = await work(controller.signal);
    // Transports and playback bridges may resolve despite cancellation; never deliver a stale result.
    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    return result;
  } finally {
    active.delete(controller);
    signal?.removeEventListener("abort", cancel);
  }
}
