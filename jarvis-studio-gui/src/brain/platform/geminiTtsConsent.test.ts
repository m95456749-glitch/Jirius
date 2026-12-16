import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secure = vi.hoisted(() => new Map<string, string>());
const native = vi.hoisted(() => ({ failNextRead: false, failNextWrite: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../tools/httpClient", () => ({ inTauri: () => true }));

import {
  hasGeminiTtsConsent,
  loadGeminiTtsConsent,
  setGeminiTtsConsent,
  withGeminiTtsAuthorization,
} from "./geminiTtsConsent";

beforeEach(() => {
  secure.clear();
  native.failNextRead = false;
  native.failNextWrite = false;
  native.invoke
    .mockReset()
    .mockImplementation(async (command: string, args: { name: string; value?: string }) => {
      if (command.endsWith("config_secret_get")) {
        if (native.failNextRead) {
          native.failNextRead = false;
          throw new Error("Keystore read failed");
        }
        return { ok: true, present: secure.has(args.name), value: secure.get(args.name) };
      }
      if (command.endsWith("config_secret_set") || command.endsWith("config_secret_delete")) {
        if (native.failNextWrite) {
          native.failNextWrite = false;
          throw new Error("Keystore write failed");
        }
        if (command.endsWith("config_secret_set")) secure.set(args.name, args.value || "");
        else secure.delete(args.name);
      }
      return { ok: true };
    });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("purpose-specific Gemini TTS consent", () => {
  it("defaults to denied and stores a distinct versioned permission in secure storage", async () => {
    expect(await loadGeminiTtsConsent()).toBe(false);
    expect(await hasGeminiTtsConsent()).toBe(false);

    await setGeminiTtsConsent(true);
    expect(secure.get("geminiTtsConsent")).toBe("gemini-tts-transcript-v1");
    expect(await hasGeminiTtsConsent()).toBe(true);

    await setGeminiTtsConsent(false);
    expect(secure.has("geminiTtsConsent")).toBe(false);
    expect(await hasGeminiTtsConsent()).toBe(false);
  });

  it("treats an unreadable encrypted consent value as denied", async () => {
    await setGeminiTtsConsent(true);
    native.failNextRead = true;
    expect(await hasGeminiTtsConsent()).toBe(false);
  });

  it("fails closed after an unconfirmed write until that setting is saved successfully", async () => {
    await setGeminiTtsConsent(true);
    native.failNextWrite = true;
    await expect(setGeminiTtsConsent(false)).rejects.toThrow("Keystore write failed");
    expect(await hasGeminiTtsConsent()).toBe(false);
    let workStarted = false;
    await expect(
      withGeminiTtsAuthorization(undefined, async () => {
        workStarted = true;
      }),
    ).rejects.toThrow();
    expect(workStarted).toBe(false);

    await setGeminiTtsConsent(false);
    expect(await hasGeminiTtsConsent()).toBe(false);
  });

  it("aborts a synthesis or playback session when consent is revoked", async () => {
    await setGeminiTtsConsent(true);
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = withGeminiTtsAuthorization(
      undefined,
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Cancelled", "AbortError")),
            { once: true },
          );
          started();
        }),
    );
    const failed = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await ready;

    await setGeminiTtsConsent(false);
    await failed;
    expect(await hasGeminiTtsConsent()).toBe(false);
  });
});
