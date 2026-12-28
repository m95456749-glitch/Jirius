export type SttProvider = "android" | "groq" | "google" | "vosk";
export interface SttSelection { provider: SttProvider; experimentalEnabled: boolean }

// These are non-secret local user preferences. API credentials and cloud consent
// remain in the existing secure Android store and are checked independently.
export const STT_PROVIDER_SETTING = "STT_PROVIDER";
export const ENABLE_EXPERIMENTAL_STT_SETTING = "ENABLE_EXPERIMENTAL_STT";
const VALID = new Set<SttProvider>(["android", "groq", "google", "vosk"]);
function localRead(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}
function localWrite(key: string, value: string): void {
  try {
    if (!globalThis.localStorage) throw new Error("Local settings storage is unavailable.");
    globalThis.localStorage.setItem(key, value);
  } catch (error) {
    throw new Error("Speech provider selection could not be saved locally.", { cause: error });
  }
}

/** Defaults closed: Native Android until the user explicitly opts into a test path. */
export async function loadSttSelection(): Promise<SttSelection> {
  const providerValue = localRead(STT_PROVIDER_SETTING);
  const provider = VALID.has(providerValue as SttProvider) ? providerValue as SttProvider : "android";
  const experimentalEnabled = localRead(ENABLE_EXPERIMENTAL_STT_SETTING) === "true";
  return { provider: experimentalEnabled ? provider : "android", experimentalEnabled };
}

/** Existing Settings destination picker calls this only after explicit user selection. */
export async function saveSttSelection(provider: SttProvider): Promise<void> {
  if (!VALID.has(provider)) throw new Error("Unsupported speech provider.");
  if (provider === "vosk" && import.meta.env.VITE_VOSK_OFFLINE !== "1")
    throw new Error("Vosk is unavailable in this build; its Android model variant has not been validated.");
  localWrite(STT_PROVIDER_SETTING, provider);
  localWrite(ENABLE_EXPERIMENTAL_STT_SETTING, provider === "android" ? "false" : "true");
}

/** Wake handoff and unsupported build variants always fail closed to Native. */
export function selectSttProvider(
  selection: SttSelection,
  options: { nativeWake?: boolean; voskAvailable?: boolean } = {},
): SttProvider {
  if (options.nativeWake || !selection.experimentalEnabled) return "android";
  if (selection.provider === "vosk" && !options.voskAvailable) return "android";
  return selection.provider;
}
