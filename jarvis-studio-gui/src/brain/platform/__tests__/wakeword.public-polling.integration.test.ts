import { afterEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => ({ unregister: async () => {} })) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../stt", () => ({ transcribe: vi.fn(), isNoiseTranscript: () => false }));
import { WakeWordListener } from "../wakeword";

const wav = btoa("RIFFxxxxWAVEfmt ");
const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await Promise.resolve(); };
const hud = new EventTarget();

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("WakeWordListener public polling integration", () => {
  it("starts, polls pending seq, receives later preRoll, transcribes, dispatches and cleans up", async () => {
    vi.useFakeTimers(); vi.stubGlobal("window", hud);
    const toast = vi.fn(); hud.addEventListener("nex:wake-diagnostic-toast", toast);
    const onCommand = vi.fn();
    let pollCount = 0;
    bridge.invoke.mockImplementation(async (command: string) => {
      if (command === "plugin:phone|start_wake_word") return { ok: true };
      if (command === "plugin:phone|companion") return { tier: "normal" };
      pollCount++;
      return pollCount < 3
        ? { seq: 9, pending: true, nativeHandoff: true, listening: true }
        : { seq: 9, pending: true, nativeHandoff: true, preRoll: wav, speech: true, listening: true };
    });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "نکس هوا چطوره؟", onCommand });
    listener.start(); await advance(150); await advance(350); await advance(350); await advance(350);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledWith("هوا چطوره؟", expect.anything()));
    expect(bridge.invoke.mock.calls.some(([c]) => c === "plugin:phone|poll_wake_word")).toBe(true);
    expect(pollCount).toBeGreaterThanOrEqual(3);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalled();
    listener.stop(); hud.removeEventListener("nex:wake-diagnostic-toast", toast);
  });

  it("keeps polling and dispatches a clip ready before first poll; one-shot native delivery is consumed once", async () => {
    vi.useFakeTimers();
    const onCommand = vi.fn();
    bridge.invoke.mockImplementation(async (command: string) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : { seq: 4, pending: true, nativeHandoff: true, preRoll: wav, speech: true });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "open settings", onCommand });
    listener.start(); await advance(500); await advance(350);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    listener.stop();
  });

  it("does not start STT/chat when native says pending but never supplies preRoll; emits clip timeout", async () => {
    vi.useFakeTimers(); vi.stubGlobal("window", hud);
    const toast = vi.fn(); hud.addEventListener("nex:wake-diagnostic-toast", toast);
    const stt = vi.fn(async () => "text"), onCommand = vi.fn();
    bridge.invoke.mockImplementation(async (command: string) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : { seq: 12, pending: true, nativeHandoff: true, listening: true });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: stt, onCommand });
    const startedAt = Date.now();
    listener.start(); await advance(500);
    await advance(19_000);
    expect(stt).not.toHaveBeenCalled(); expect(onCommand).not.toHaveBeenCalled();
    expect(toast.mock.calls.some(([e]) => String(e?.detail?.text).includes("Clip missing/timeout"))).toBe(true);
    // Poll begins at t=500 ms; the 19 s timeout is measured from pending seq observation,
    // not added after native's independent <=15 s capture window.
    expect(Date.now() - startedAt).toBe(19_500);
    listener.stop(); hud.removeEventListener("nex:wake-diagnostic-toast", toast);
  });

  it("preserves one trace through STT, command and cleanup when HUD dispatch throws", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { dispatchEvent: () => { throw new Error("HUD unavailable"); } });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const onCommand = vi.fn();
    bridge.invoke.mockImplementation(async (command: string) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : { seq: 31, pending: true, nativeHandoff: true, preRoll: wav, speech: true });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "open settings", onCommand });
    listener.start(); await advance(500);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    await advance(1_500);
    const traceLogs = info.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("trace=31"));
    for (const stage of ["JS_POLL", "CLIP_ATTACHED", "STT_START", "STT_RESULT", "COMMAND", "CLEANUP", "REARM_SCHEDULED", "REARM_EXECUTED"])
      expect(traceLogs.some((line) => line.includes(`stage=${stage}`)), stage).toBe(true);
    expect(onCommand).toHaveBeenCalledTimes(1);
    listener.stop();
  });

  it("does not transcribe speech=false; false/absent handoff follows ordinary wake filtering", async () => {
    vi.useFakeTimers();
    const stt = vi.fn(async () => "نکس فرمان"); const onCommand = vi.fn();
    bridge.invoke.mockImplementation(async (command: string) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : { seq: 2, pending: true, nativeHandoff: true, preRoll: wav, speech: false });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: stt, onCommand });
    listener.start(); await advance(150); await advance(350); await advance(100);
    expect(stt).not.toHaveBeenCalled(); expect(onCommand).not.toHaveBeenCalled();
    listener.stop();
  });
});
