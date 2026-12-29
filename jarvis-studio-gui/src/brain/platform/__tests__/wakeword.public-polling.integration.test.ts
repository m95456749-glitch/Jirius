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
    bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => {
      if (command === "plugin:phone|start_wake_word") return { ok: true };
      if (command === "plugin:phone|companion") return { tier: "normal" };
      if (command === "plugin:phone|poll_wake_word" && args?.action) return { ok: args.seq === 9, summary: "sequence-scoped test ACK" };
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
    bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : args?.action ? { ok: args.seq === 4, summary: "sequence-scoped test ACK" }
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
    bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : args?.action ? { ok: args.seq === 12, summary: "sequence-scoped test ACK" }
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
    bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : args?.action ? { ok: args.seq === 31, summary: "sequence-scoped test ACK" }
      : { seq: 31, pending: true, nativeHandoff: true, preRoll: wav, speech: true });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "open settings", onCommand });
    listener.start(); await advance(500);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    await advance(1_500);
    const traceLogs = info.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("trace=31"));
    for (const stage of ["JS_POLL", "CLIP_ATTACHED", "STT_START", "STT_RESULT", "COMMAND", "CLEANUP"])
      expect(traceLogs.some((line) => line.includes(`stage=${stage}`)), stage).toBe(true);
    expect(bridge.invoke.mock.calls.some(([command, args]) => command === "plugin:phone|poll_wake_word" && args?.action === "turn_complete" && args?.seq === 31)).toBe(true);
    expect(onCommand).toHaveBeenCalledTimes(1);
    listener.stop();
  });

  it("continues production poll processing with a device-scale clip when debug ACK rejects or stays pending", async () => {
    vi.useFakeTimers();
    const payload = btoa("RIFFxxxxWAVE" + "x".repeat(295712));
    expect(payload.length).toBe(394300);
    bridge.invoke.mockClear();
    const onCommand = vi.fn();
    const order: string[] = [];
    let pollResolve!: (value: unknown) => void;
    bridge.invoke.mockImplementation((command: string, args?: { stage?: string; action?: string; seq?: number }) => {
      if (command === "plugin:phone|poll_wake_word" && args?.action) { order.push(`control:${args.action}`); return Promise.resolve({ ok: args.seq === 77, summary: "sequence-scoped test ACK" }); }
      if (command === "plugin:phone|wake_debug_trace") order.push(`ack:${args?.stage}`);
      if (command === "plugin:phone|poll_wake_word") order.push("poll");
      if (command === "plugin:phone|start_wake_word") return Promise.resolve({ ok: true });
      if (command === "plugin:phone|companion") return Promise.resolve({ tier: "normal" });
      if (command === "plugin:phone|wake_debug_trace") return Promise.reject(new Error("diagnostic transport rejected"));
      if (command === "plugin:phone|poll_wake_word") return new Promise((resolve) => { pollResolve = resolve; });
      return Promise.resolve({});
    });
    const stt = vi.fn(async (blob: Blob) => {
      expect(blob.size).toBe(295724);
      return "open settings";
    });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: stt, onCommand });
    listener.start(); await advance(500);
    expect(pollResolve).toBeTypeOf("function");
    pollResolve({ seq: 77, pending: true, nativeHandoff: true, preRoll: payload, speech: true, listening: true });
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledWith("open settings", expect.anything()));
    expect(stt).toHaveBeenCalledTimes(1);
    await advance(1_500);
    expect(order).toContain("ack:JS_FINALLY");
    expect(order).toContain("control:clip_received");
    expect(order).toContain("control:turn_complete");
    const controlIndex = order.indexOf("ack:ACK_CONTROL_BEFORE_POLL");
    const pollIndex = order.indexOf("poll");
    const resolvedIndex = order.indexOf("ack:JS_POLL_RESOLVED");
    expect(controlIndex).toBeGreaterThanOrEqual(0);
    expect(controlIndex).toBeLessThan(pollIndex);
    expect(pollIndex).toBeLessThan(resolvedIndex);
    expect(order.filter((entry) => entry === "ack:ACK_CONTROL_BEFORE_POLL")).toHaveLength(1);
    listener.stop();

    vi.useFakeTimers();
    bridge.invoke.mockClear();
    bridge.invoke.mockImplementation((command: string, args?: { action?: string; seq?: number }) => {
      if (command === "plugin:phone|start_wake_word") return Promise.resolve({ ok: true });
      if (command === "plugin:phone|companion") return Promise.resolve({ tier: "normal" });
      if (command === "plugin:phone|wake_debug_trace") return new Promise(() => {});
      if (args?.action) return Promise.resolve({ ok: args.seq === 78, summary: "sequence-scoped test ACK" });
      return Promise.resolve({ seq: 78, pending: true, nativeHandoff: true, preRoll: payload, speech: true, listening: true });
    });
    const pendingOnCommand = vi.fn();
    let pollsAtDispatch = 0;
    const pendingListener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "open settings", onCommand: (...args) => {
      pollsAtDispatch = bridge.invoke.mock.calls.filter(([c]) => c === "plugin:phone|poll_wake_word").length;
      pendingOnCommand(...args);
    } });
    pendingListener.start(); await advance(500);
    await vi.waitFor(() => expect(pendingOnCommand).toHaveBeenCalledTimes(1));
    expect(pollsAtDispatch).toBeGreaterThanOrEqual(1);
    pendingListener.stop();
  });

  it("does not issue another production poll while the current poll invoke remains pending", async () => {
    vi.useFakeTimers();
    let polls = 0;
    bridge.invoke.mockImplementation((command: string) => {
      if (command === "plugin:phone|start_wake_word") return Promise.resolve({ ok: true });
      if (command === "plugin:phone|companion") return Promise.resolve({ tier: "normal" });
      if (command === "plugin:phone|poll_wake_word") { polls++; return new Promise(() => {}); }
      return Promise.resolve({});
    });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "", onCommand: vi.fn() });
    listener.start(); await advance(500);
    expect(polls).toBe(1);
    await advance(1_000);
    expect(polls).toBe(1);
    listener.stop();
  });

  it("finally runs for Blob failure, STT rejection, and empty STT output", async () => {
    vi.useFakeTimers();
    const states = ["blob", "stt", "empty"] as const;
    for (const [index, failure] of states.entries()) {
      bridge.invoke.mockClear();
      const onCommand = vi.fn();
      bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => command === "plugin:phone|start_wake_word"
        ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
        : args?.action ? { ok: args.seq === 80 + index, summary: "sequence-scoped test ACK" }
        : { seq: 80 + index, pending: true, nativeHandoff: true, preRoll: wav, speech: true, listening: true });
      const originalBlob = globalThis.Blob;
      if (failure === "blob") vi.stubGlobal("Blob", class { constructor() { throw new Error("blob construction failed"); } });
      const stt = failure === "stt" ? vi.fn(async () => { throw new Error("STT rejected"); }) : vi.fn(async () => failure === "empty" ? "" : "open settings");
      const listener = new WakeWordListener({ isBusy: () => false, transcribe: stt, onCommand });
      listener.start(); await advance(500); await advance(150);
      if (failure !== "blob") expect(stt).toHaveBeenCalledTimes(1);
      expect(onCommand).not.toHaveBeenCalled();
      listener.stop(); vi.stubGlobal("Blob", originalBlob);
    }
  });

  it("does not transcribe speech=false; false/absent handoff follows ordinary wake filtering", async () => {
    vi.useFakeTimers();
    const stt = vi.fn(async () => "نکس فرمان"); const onCommand = vi.fn();
    bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => command === "plugin:phone|start_wake_word"
      ? { ok: true } : command === "plugin:phone|companion" ? { tier: "normal" }
      : args?.action ? { ok: args.seq === 2, summary: "sequence-scoped test ACK" }
      : { seq: 2, pending: true, nativeHandoff: true, preRoll: wav, speech: false });
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: stt, onCommand });
    listener.start(); await advance(150); await advance(350); await advance(100);
    expect(stt).not.toHaveBeenCalled(); expect(onCommand).not.toHaveBeenCalled();
    listener.stop();
  });
});
