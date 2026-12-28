import { afterEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => ({ unregister: async () => {} })) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../stt", () => ({ transcribe: vi.fn(), isNoiseTranscript: () => false }));
import { WakeWordListener } from "../wakeword";

const poll = "plugin:phone|poll_wake_word";
const start = "plugin:phone|start_wake_word";
const companion = "plugin:phone|companion";
const controlCalls = (action: string) => calls(poll).filter(([, args]) => (args as any)?.action === action);
const receiptCalls = () => controlCalls("clip_received");
const completeCalls = () => controlCalls("turn_complete");
const wav = btoa("RIFFxxxxWAVEfmt ");
const tick = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await Promise.resolve(); };

function launch(options: Record<string, unknown> = {}, response: unknown = {
  seq: 410, pending: true, nativeHandoff: true, preRoll: wav, speech: true,
}) {
  bridge.invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === start) return { ok: true };
    if (command === companion) return { tier: "normal" };
    if (command === poll && args?.action) return { ok: true };
    if (command === poll) return response;
    return { ok: true };
  });
  const listener = new WakeWordListener({
    isBusy: () => false,
    transcribe: async () => "Hey Nex open settings",
    onCommand: vi.fn(),
    ...options,
  } as any);
  listener.start();
  return listener;
}

const calls = (command: string) => bridge.invoke.mock.calls.filter(([name]) => name === command);

afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllTimers(); bridge.invoke.mockReset();
});

describe("live wake turn contract (production WakeWordListener + bridge boundary)", () => {
  it("keeps ordinary polling action-free and accepts the legacy wake-state response", async () => {
    vi.useFakeTimers();
    const listener = launch();
    await tick(600);
    expect(calls(poll).some(([, args]) => !(args as any)?.action)).toBe(true);
    expect(receiptCalls()).toHaveLength(1);
    listener.stop();
  });

  it("acknowledges clip receipt only after a valid Blob is constructed", async () => {
    vi.useFakeTimers();
    const listener = launch();
    await tick(600);
    expect(receiptCalls()).toHaveLength(1);
    expect(receiptCalls()[0][1]).toMatchObject({ seq: 410 });
    listener.stop();
  });

  it("does not acknowledge receipt when Blob construction fails and completes the turn as error", async () => {
    vi.useFakeTimers();
    const RealBlob = globalThis.Blob;
    vi.stubGlobal("Blob", class { constructor() { throw new Error("injected Blob failure"); } });
    const listener = launch();
    await tick(600);
    expect(receiptCalls()).toHaveLength(0);
    expect(completeCalls()).toHaveLength(1);
    expect(completeCalls()[0][1]).toMatchObject({ seq: 410, outcome: "error" });
    vi.stubGlobal("Blob", RealBlob);
    listener.stop();
  });

  it.each([
    ["empty", async () => ""],
    ["error", async () => { throw new Error("injected STT error"); }],
  ])("reports one terminal turn outcome for STT %s", async (outcome, transcribe) => {
    vi.useFakeTimers();
    const transcribeSpy = vi.fn(transcribe);
    const listener = launch({ transcribe: transcribeSpy });
    await tick(600);
    expect(completeCalls()).toHaveLength(1);
    expect(completeCalls()[0][1]).toMatchObject({ seq: 410, outcome });
    expect(transcribeSpy).toHaveBeenCalledTimes(1);
    listener.stop();
  });

  it("never retries an ambiguous STT timeout or dispatches a late result", async () => {
    vi.useFakeTimers();
    let resolveStt!: (text: string) => void;
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { resolveStt = resolve; }));
    const onCommand = vi.fn();
    const listener = launch({ transcribe, onCommand });
    await tick(600);
    expect(transcribe).toHaveBeenCalledTimes(1);
    await tick(31_000);
    expect(completeCalls()).toHaveLength(1);
    expect(completeCalls()[0][1]).toMatchObject({ seq: 410, outcome: "timeout" });
    resolveStt("Hey Nex late result");
    await tick(0);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(onCommand).not.toHaveBeenCalled();
    listener.stop();
  });

  it("awaits command delivery and reports rejection once without redispatch", async () => {
    vi.useFakeTimers();
    const delivered = Promise.reject(new Error("injected delivery rejection"));
    delivered.catch(() => {});
    const onCommand = vi.fn(() => delivered);
    const listener = launch({ onCommand });
    await tick(600);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(completeCalls()).toHaveLength(1);
    expect(completeCalls()[0][1]).toMatchObject({ seq: 410, outcome: "error" });
    listener.stop();
  });

  it("deduplicates duplicate poll responses before receipt and STT", async () => {
    vi.useFakeTimers();
    const transcribe = vi.fn(async () => "Hey Nex open settings");
    const onCommand = vi.fn();
    const listener = launch({ transcribe, onCommand });
    await tick(2_000);
    expect(receiptCalls()).toHaveLength(1);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(completeCalls()).toHaveLength(1);
    listener.stop();
  });

  it("does not let stale or duplicate receipt/completion ACKs affect a newer active seq", async () => {
    vi.useFakeTimers();
    const listener = launch({}, { seq: 411, pending: true, nativeHandoff: true, preRoll: wav, speech: true });
    await tick(600);
    await bridge.invoke.mock.results.at(-1)?.value;
    expect(receiptCalls()).toHaveLength(1);
    expect(completeCalls()).toHaveLength(1);
    const payload = completeCalls()[0][1] as any;
    expect(payload.seq).toBe(411);
    expect(receiptCalls()[0][1]).toMatchObject({ seq: 411 });
    listener.stop();
  });

  it("keeps the native turn alive while conversation/TTS microphone ownership is active", async () => {
    vi.useFakeTimers();
    const listener = launch({ onCommand: vi.fn(), deferRearm: () => true });
    await tick(2_000);
    expect(completeCalls()[0]?.[1]).toMatchObject({ deferRearm: true });
    listener.stop();
  });

  it("stop during STT invalidates late success and never asks JS to rearm", async () => {
    vi.useFakeTimers();
    let resolveStt!: (text: string) => void;
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { resolveStt = resolve; }));
    const onCommand = vi.fn();
    const listener = launch({ transcribe, onCommand });
    await tick(600);
    expect(transcribe).toHaveBeenCalledTimes(1);
    listener.stop();
    resolveStt("Hey Nex late after stop");
    await tick(0);
    expect(onCommand).not.toHaveBeenCalled();
    expect(calls(start)).toHaveLength(1);
  });
});
