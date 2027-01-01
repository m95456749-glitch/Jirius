import { afterEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => ({ unregister: async () => {} })) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../stt", () => ({ transcribe: vi.fn(), isNoiseTranscript: () => false }));
import { WakeWordListener } from "../wakeword";
import { getVoiceDiagnostics, resetVoiceDiagnosticsForTests, subscribeVoiceDiagnostics, summarizeLatestTurn } from "../voiceDiagnostics";
import { beginLatencyTrace, resetLatencyTraceForTests } from "../latencyTrace";
import { getWordLossCounters, resetWordLossCounters } from "../wordLossCounters";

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
  it("keeps production invokes and turn outcomes identical with throwing/rejecting diagnostics", async () => {
    vi.useFakeTimers();
    const run = async (mode: "off" | "sync-subscriber" | "rejected-subscriber" | "toast-throw" | "no-native-listener") => {
      resetVoiceDiagnosticsForTests();
      bridge.invoke.mockReset();
      bridge.add.mockReset();
      bridge.add.mockImplementation(async () => ({ unregister: async () => {} }));
      if (mode === "no-native-listener") bridge.add.mockRejectedValue(new Error("no event listener"));
      bridge.invoke.mockImplementation(async (command: string, args?: any) => {
        if (command === start) return { ok: true };
        if (command === companion) return { tier: "normal" };
        if (command === poll && args?.action) return { ok: true };
        if (command === poll) return { seq: 410, pending: true, nativeHandoff: true, preRoll: wav, speech: true };
        return { ok: true };
      });
      const stop = mode === "sync-subscriber" ? subscribeVoiceDiagnostics(() => { throw new Error("viewer throw"); })
        : mode === "rejected-subscriber" ? subscribeVoiceDiagnostics(() => Promise.reject(new Error("viewer rejection")) as any) : () => {};
      if (mode === "toast-throw") vi.stubGlobal("window", { dispatchEvent: () => { throw new Error("toast failure"); } });
      const transcribe = vi.fn(async () => "Hey Nex open settings");
      const onCommand = vi.fn(async () => true);
      const listener = new WakeWordListener({ isBusy: () => false, transcribe, onCommand } as any);
      listener.start();
      await tick(700);
      const result = { calls: bridge.invoke.mock.calls.map(([name, args]) => [name, args]), stt: transcribe.mock.calls.length, delivery: onCommand.mock.calls.length };
      listener.stop(); stop();
      await Promise.resolve(); await Promise.resolve();
      return result;
    };
    const baseline = await run("off");
    for (const mode of ["sync-subscriber", "rejected-subscriber", "toast-throw", "no-native-listener"] as const) {
      expect(await run(mode)).toEqual(baseline);
    }
  });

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

  it("records only observed milestones for a successful production listener turn", async () => {
    vi.useFakeTimers(); resetVoiceDiagnosticsForTests();
    const listener = launch();
    await tick(600);
    const stages = getVoiceDiagnostics().map((event) => event.stage);
    expect(stages).toEqual(expect.arrayContaining([
      "CLIP_POLL_ATTACHED", "CLIP_BLOB_OK", "CLIP_RECEIPT_ACK_OK", "STT_START",
      "STT_SUCCESS", "COMMAND_DISPATCH_START", "COMMAND_DISPATCH_SUCCESS", "TURN_COMPLETE_SENT",
    ]));
    expect(summarizeLatestTurn().lastSuccessfulStage).toBe("TURN_COMPLETE_ACK_OK");
    listener.stop();
  });

  it("links COMMAND_DISPATCH_SUCCESS to the latency turn active at dispatch start, not the wake id", async () => {
    vi.useFakeTimers(); resetVoiceDiagnosticsForTests(); resetLatencyTraceForTests();
    const latencyTurn = beginLatencyTrace();
    const listener = launch();
    await tick(600);
    const success = getVoiceDiagnostics().find((event) => event.stage === "COMMAND_DISPATCH_SUCCESS");
    expect(success).toMatchObject({ turnId: String(latencyTurn), reasonCode: "none" });
    listener.stop();
    resetLatencyTraceForTests();
  });

  it("marks COMMAND_DISPATCH_SUCCESS as not linked when no latency turn is active", async () => {
    vi.useFakeTimers(); resetVoiceDiagnosticsForTests(); resetLatencyTraceForTests();
    const listener = launch();
    await tick(600);
    const success = getVoiceDiagnostics().find((event) => event.stage === "COMMAND_DISPATCH_SUCCESS");
    expect(success).toMatchObject({ turnId: null, reasonCode: "no_latency_turn" });
    listener.stop();
  });

  it.each([
    ["Blob", () => ({ failBlob: true }), "CLIP_BLOB_ERROR"],
    ["STT", () => ({ transcribe: async () => { throw new Error("injected STT failure"); } }), "STT_ERROR"],
    ["delivery", () => ({ onCommand: async () => { throw new Error("injected delivery failure"); } }), "COMMAND_DISPATCH_ERROR"],
  ])("summarizes %s failure at its first observed failure", async (_label, options, expectedStage) => {
    vi.useFakeTimers(); resetVoiceDiagnosticsForTests();
    const configured = (options as () => Record<string, unknown>)();
    const oldBlob = globalThis.Blob;
    if (configured.failBlob) vi.stubGlobal("Blob", class { constructor() { throw new Error("injected Blob failure"); } });
    resetWordLossCounters();
    const listener = launch(configured);
    await tick(700);
    expect(summarizeLatestTurn().firstFailed?.stage).toBe(expectedStage);
    // Track W: a failed STT result is counted once, content-free. Blob/delivery failures are not STT loss.
    expect(getWordLossCounters().word_lost_stt_error).toBe(expectedStage === "STT_ERROR" ? 1 : 0);
    expect(summarizeLatestTurn().firstFailed?.reasonCode).not.toMatch(/injected|secret|private/i);
    listener.stop();
    vi.stubGlobal("Blob", oldBlob);
  });
});
