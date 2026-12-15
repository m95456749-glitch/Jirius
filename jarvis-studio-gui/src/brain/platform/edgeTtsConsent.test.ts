import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../tools/httpClient", () => ({ inTauri: () => true }));

import {
  hasEdgeTtsConsent,
  loadEdgeTtsConsent,
  setEdgeTtsConsent,
  withEdgeTtsAuthorization,
} from "./edgeTtsConsent";

let stored: string | null;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

beforeEach(() => {
  stored = null;
  native.invoke.mockReset();
  native.invoke.mockImplementation(async (command: string, args: { name?: string; value?: string }) => {
    if (command === "plugin:phone|config_secret_get") {
      return { ok: true, present: stored !== null, ...(stored === null ? {} : { value: stored }) };
    }
    if (command === "plugin:phone|config_secret_set") {
      stored = args.value ?? null;
      return { ok: true };
    }
    if (command === "plugin:phone|config_secret_delete") {
      stored = null;
      return { ok: true };
    }
    throw new Error(`unexpected command: ${command}`);
  });
});

describe("Edge TTS reply-text consent", () => {
  it("is denied until the explicit secure Settings control grants it", async () => {
    expect(await loadEdgeTtsConsent()).toBe(false);
    expect(await hasEdgeTtsConsent()).toBe(false);
    await setEdgeTtsConsent(true);
    expect(stored).toBe("edge-tts-transcript-v1");
    expect(await loadEdgeTtsConsent()).toBe(true);
  });

  it("fails closed when the secure store cannot be read", async () => {
    native.invoke.mockRejectedValue(new Error("Keystore unavailable"));
    expect(await hasEdgeTtsConsent()).toBe(false);
    await expect(loadEdgeTtsConsent()).rejects.toThrow("Keystore unavailable");
  });

  it("does not run work when consent is absent", async () => {
    const work = vi.fn(async () => "audio");
    await expect(withEdgeTtsAuthorization(undefined, work)).rejects.toThrow("separate consent");
    expect(work).not.toHaveBeenCalled();
  });

  it("aborts active synthesis/playback authorization when consent is revoked", async () => {
    stored = "edge-tts-transcript-v1";
    let activeSignal: AbortSignal | undefined;
    const running = withEdgeTtsAuthorization(undefined, (signal) => {
      activeSignal = signal;
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
      });
    });
    await flush();
    expect(activeSignal?.aborted).toBe(false);
    await setEdgeTtsConsent(false);
    expect(activeSignal?.aborted).toBe(true);
    await expect(running).rejects.toThrow("Cancelled");
    expect(stored).toBeNull();
  });
});
