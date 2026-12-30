import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => ({ unregister: async () => {} })) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../stt", () => ({ transcribe: vi.fn(), isNoiseTranscript: () => false }));

import { WakeWordListener } from "../wakeword";
import { getVoiceDiagnostics, resetVoiceDiagnosticsForTests } from "../voiceDiagnostics";

// Exact device sequence: nativeHandoff is ABSENT on every poll (serde drops it today).
// Missing: pending, paused, no clip. Then same-seq Attached (valid WAV) while still paused,
// repeated identical Attached, then native cleanup. No unpaused Attached ever arrives.
const poll = "plugin:phone|poll_wake_word";
const start = "plugin:phone|start_wake_word";
const companion = "plugin:phone|companion";
const wav = btoa("RIFFxxxxWAVE" + "A".repeat(200));
const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await Promise.resolve(); };
// wire: "absent" = the device sequence as JS receives it today; "true" = after the Rust field is serialized.
type Wire = { nativeHandoff?: boolean };
const missing = (seq: number, w: Wire) => ({ seq, pending: true, listening: false, stoppedByUser: false, pausedForSpeech: true, ...w });
const attached = (seq: number, w: Wire) => ({ ...missing(seq, w), speech: true, preRoll: wav });
const cleaned = (seq: number, w: Wire) => ({ seq, pending: false, listening: false, stoppedByUser: false, pausedForSpeech: false, ...w });

function respondWith(states: Array<Record<string, unknown>>) {
  let last: Record<string, unknown> = states.at(-1) ?? {};
  bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => {
    if (command === start) return { ok: true };
    if (command === companion) return { tier: "normal" };
    if (command === poll && args?.action) return { ok: true };
    if (command === poll) { last = states.shift() ?? last; return last; }
    return {};
  });
}

beforeEach(() => { vi.useFakeTimers(); resetVoiceDiagnosticsForTests(); bridge.invoke.mockReset(); bridge.add.mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllTimers(); });

describe("exact device sequence: paused Missing then same-seq Attached", () => {
  it.each([
    [1, {}], [2, {}], [1, { nativeHandoff: true }], [2, { nativeHandoff: true }],
  ] as Array<[number, Wire]>)("seq %i (wire %j): dispatches exactly once while paused, and cleanup creates no turn", async (seq, w) => {
    respondWith([missing(seq, w), missing(seq, w), attached(seq, w), attached(seq, w), attached(seq, w), cleaned(seq, w), cleaned(seq, w)]);
    const transcribe = vi.fn(async () => "Hey Nex open settings");
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => false, transcribe, onCommand });
    listener.start();
    await advance(500);
    // Paused Missing must not mark the sequence as dispatched.
    await advance(350);
    expect(onCommand).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
    expect((listener as unknown as { pendingHandledSeq: number }).pendingHandledSeq).not.toBe(seq);
    // Same-seq Attached while still paused enters the handoff path once.
    await advance(350);
    await advance(350);
    await advance(350);
    await advance(350);
    await advance(350);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    expect(transcribe).toHaveBeenCalledTimes(1);
    // Native receipt ACK is part of the nativeHandoff=true wire only.
    expect(bridge.invoke.mock.calls.filter(([c, a]) => c === poll && a?.action === "clip_received")).toHaveLength(w.nativeHandoff ? 1 : 0);
    expect(bridge.invoke.mock.calls.filter(([c, a]) => c === poll && a?.action === "turn_complete")).toHaveLength(1);
    const dispatches = getVoiceDiagnostics().filter((e) => e.stage === "HANDOFF_DISPOSITION" && e.disposition === "dispatch");
    expect(dispatches).toHaveLength(1);
    expect(getVoiceDiagnostics().filter((e) => e.stage === "WAKE_DETECTED")).toHaveLength(1);
    // Repeated Attached after dispatch and cleanup: no duplicate STT or chat.
    await advance(2000);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledTimes(1);
    listener.stop();
    await advance(0);
    vi.clearAllTimers();
  });
});
