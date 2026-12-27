import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENABLE_EXPERIMENTAL_STT_SETTING, loadSttSelection, saveSttSelection, selectSttProvider, STT_PROVIDER_SETTING } from "./sttProviderSelector";

const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
};

describe("STT provider selector", () => {
  beforeEach(() => { values.clear(); vi.stubGlobal("localStorage", storage); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("defaults to Native and keeps the experimental switch off on missing storage", async () => {
    await expect(loadSttSelection()).resolves.toEqual({ provider: "android", experimentalEnabled: false });
    expect(selectSttProvider({ provider: "groq", experimentalEnabled: false })).toBe("android");
  });

  it("requires explicit opt-in and selection for cloud; wake always stays Native", async () => {
    values.set(STT_PROVIDER_SETTING, "groq");
    await expect(loadSttSelection()).resolves.toEqual({ provider: "android", experimentalEnabled: false });
    await saveSttSelection("groq");
    const selection = await loadSttSelection();
    expect(selection).toEqual({ provider: "groq", experimentalEnabled: true });
    expect(selectSttProvider(selection)).toBe("groq");
    expect(selectSttProvider(selection, { nativeWake: true })).toBe("android");
  });

  it("fails closed to Native when Vosk is not validated in this build", () => {
    expect(selectSttProvider({ provider: "vosk", experimentalEnabled: true }, { voskAvailable: false })).toBe("android");
  });

  it("stores no credentials in provider preference values", async () => {
    await saveSttSelection("google");
    expect(values.get(STT_PROVIDER_SETTING)).toBe("google");
    expect(values.get(ENABLE_EXPERIMENTAL_STT_SETTING)).toBe("true");
    expect([...values.values()].every((value) => !/key|token|credential/i.test(value))).toBe(true);
  });
});
