import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../tools/httpClient";
import { saveSttSelection } from "./sttProviderSelector";

/** Consent is separate from API credentials and defaults to denied on every error. */
export type CloudAudioProvider = "groq" | "google" | "android";
const NAMES: Record<CloudAudioProvider, string> = {
  android: "cloudAudioConsentAndroid",
  groq: "cloudAudioConsentGroq",
  google: "cloudAudioConsentGoogle",
};
const PROVIDER_NAME = "cloudAudioProvider";
const CONSENT_VERSION = "audio-transcription-v1";
export const CLOUD_AUDIO_SETTINGS_CHANGED = "arvo-cloud-audio-settings-changed";

let changing = 0;
// A failed write must not silently reactivate the old consent in this process.
// Only a successful retry of that same setting clears the latch.
const unconfirmedWrites = new Set<string>();
const active = new Set<AbortController>();

type SecretResult = { ok?: boolean; present?: boolean; value?: string; summary?: string };

async function readStrict(name: string): Promise<string | null> {
  if (!inTauri()) throw new Error("Secure Android storage is unavailable.");
  const result = await invoke("plugin:phone|config_secret_get", { name }) as SecretResult;
  if (result?.ok !== true) throw new Error(result?.summary || "Secure storage could not be read.");
  if (result.present === false) return null;
  if (result.present !== true || typeof result.value !== "string") throw new Error("Invalid secure storage response.");
  return result.value;
}

async function read(name: string): Promise<string | null> {
  try { return await readStrict(name); } catch { return null; }
}

/** UI must distinguish a denied consent from an unreadable store. */
export async function loadCloudAudioPrivacy(): Promise<{ provider: CloudAudioProvider | null; groq: boolean; google: boolean; android: boolean }> {
  const [provider, groq, google, android] = await Promise.all([
    readStrict(PROVIDER_NAME), readStrict(NAMES.groq), readStrict(NAMES.google), readStrict(NAMES.android),
  ]);
  return { provider: provider === "groq" || provider === "google" || provider === "android" ? provider : "android",
    groq: groq === CONSENT_VERSION, android: android === CONSENT_VERSION, google: google === CONSENT_VERSION };
}

async function write(name: string, value: string | null): Promise<void> {
  if (!inTauri()) throw new Error("Secure audio consent is available only in the Android app.");
  if (changing) throw new Error("Another audio privacy change is still being saved.");
  changing++;
  unconfirmedWrites.add(name);
  for (const controller of active) controller.abort();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CLOUD_AUDIO_SETTINGS_CHANGED));
  try {
    const result = await invoke(value === null ? "plugin:phone|config_secret_delete" : "plugin:phone|config_secret_set",
      value === null ? { name } : { name, value }) as SecretResult;
    if (result?.ok !== true) throw new Error(result?.summary || "Could not save audio privacy settings securely.");
    unconfirmedWrites.delete(name);
  } finally {
    changing--;
    if (typeof window !== "undefined") window.dispatchEvent(new Event(CLOUD_AUDIO_SETTINGS_CHANGED));
  }
}

export async function hasCloudAudioConsent(provider: CloudAudioProvider): Promise<boolean> {
  return (await read(NAMES[provider])) === CONSENT_VERSION;
}

/** Called only by the explicit user-facing privacy controls. */
export async function setCloudAudioConsent(provider: CloudAudioProvider, granted: boolean): Promise<void> {
  await write(NAMES[provider], granted ? CONSENT_VERSION : null);
}

export async function getCloudAudioProvider(): Promise<CloudAudioProvider | null> {
  const value = await read(PROVIDER_NAME);
  return value === "groq" || value === "google" || value === "android" ? value : null;
}

/** Provider selection and permission are distinct; selecting does not grant consent. */
export async function setCloudAudioProvider(provider: CloudAudioProvider | null): Promise<void> {
  const selected = provider ?? "android";
  // Save the local fail-closed selection first; if secure setting persistence fails,
  // the process remains on Native. Consent remains separate and is never granted here.
  await saveSttSelection(selected);
  await write(PROVIDER_NAME, selected);
}

/** Human-readable name for an audio consent provider in user-facing messages. */
function providerLabel(provider: CloudAudioProvider): string {
  return provider === "groq" ? "Groq" : provider === "android" ? "Android" : "Google";
}

export async function requireCloudAudioConsent(provider: CloudAudioProvider): Promise<void> {
  if (changing || unconfirmedWrites.size || await getCloudAudioProvider() !== provider || !(await hasCloudAudioConsent(provider)) || changing || unconfirmedWrites.size) {
    const label = providerLabel(provider);
    throw new Error(`ارسال صوت به ${label} نیازمند انتخاب مقصد و اجازهٔ صریح در تنظیمات صدا است. Audio upload to ${label} requires your explicit permission in Settings → Voice.`);
  }
}

export async function requireCloudAudioReady(keys: { groqKey?: string; vertexSaJson?: string }): Promise<CloudAudioProvider> {
  const provider = await getCloudAudioProvider();
  if (!provider) throw new Error("مقصد تبدیل گفتار را در تنظیمات صدا انتخاب کنید. Choose an audio transcription provider in Settings → Voice.");
  if (provider === "groq" && !keys.groqKey?.trim()) throw new Error("Add a Groq API key in Settings first.");
  if (provider === "google" && !keys.vertexSaJson?.trim()) throw new Error("Add Google Cloud service account credentials in Settings first.");
  await requireCloudAudioConsent(provider);
  return provider;
}

/** Register before any asynchronous selection or consent read. */
export async function withCloudAudioRequest<T>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel);
  if (signal?.aborted || changing || unconfirmedWrites.size) controller.abort();
  active.add(controller);
  try {
    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const result = await work(controller.signal);
    // Some transports may resolve despite abort; never deliver a stale result.
    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    return result;
  } finally {
    active.delete(controller);
    signal?.removeEventListener("abort", cancel);
  }
}

export async function withCloudAudioAuthorization<T>(provider: CloudAudioProvider, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return withCloudAudioRequest(signal, async (uploadSignal) => {
    await requireCloudAudioConsent(provider);
    if (uploadSignal.aborted) throw new DOMException("Cancelled", "AbortError");
    return work(uploadSignal);
  });
}
