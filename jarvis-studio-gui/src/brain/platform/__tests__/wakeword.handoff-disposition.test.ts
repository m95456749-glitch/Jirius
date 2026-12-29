import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => ({ unregister: async () => {} })) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../stt", () => ({ transcribe: vi.fn(), isNoiseTranscript: () => false }));

import { WakeWordListener } from "../wakeword";
import { formatSanitizedVoiceLog, getVoiceDiagnostics, resetVoiceDiagnosticsForTests } from "../voiceDiagnostics";

const poll = "plugin:phone|poll_wake_word";
const start = "plugin:phone|start_wake_word";
const companion = "plugin:phone|companion";
const sentinelAudio = "SENTINEL_AUDIO_PAYLOAD_DO_NOT_LOG";
const sentinelTranscript = "SENTINEL_TRANSCRIPT_DO_NOT_LOG";
const wav = btoa(`RIFFxxxxWAVE${sentinelAudio}`);
const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await Promise.resolve(); };

function respondWith(states: Array<Record<string, unknown>>) {
  let last = states.at(-1) ?? {};
  bridge.invoke.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) => {
    if (command === start) return { ok: true };
    if (command === companion) return { tier: "normal" };
    if (command === poll && args?.action) return { ok: args.seq === 1 || args.seq === 2 || args.seq === 3 };
    if (command === poll) {
      last = states.shift() ?? last;
      return last;
    }
    return {};
  });
}

const handoffEvents = () => getVoiceDiagnostics().filter((event) => event.stage === "HANDOFF_DISPOSITION");
const stop = async (listener: WakeWordListener) => { listener.stop(); await advance(0); vi.clearAllTimers(); };

beforeEach(() => { vi.useFakeTimers(); resetVoiceDiagnosticsForTests(); bridge.invoke.mockReset(); bridge.add.mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllTimers(); });

describe("HANDOFF_DISPOSITION observation", () => {
  it("records baseline→missing→attached dispatch, actual entry/preblob state, and sanitized copy output", async () => {
    respondWith([
      { seq: 0, pending: false, nativeHandoff: false, listening: true, stoppedByUser: false, pausedForSpeech: false },
      { seq: 1, pending: true, nativeHandoff: true, listening: true, stoppedByUser: false, pausedForSpeech: false },
      { seq: 1, pending: true, nativeHandoff: true, listening: true, stoppedByUser: false, pausedForSpeech: false, preRoll: wav, speech: true },
    ]);
    const transcribe = vi.fn(async () => sentinelTranscript);
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => false, transcribe, onCommand });
    listener.start();
    await advance(500);
    await advance(350);
    await advance(350);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));

    const events = handoffEvents();
    expect(events.filter((event) => event.phase === "poll").map((event) => event.disposition)).toEqual(["dispatch"]);
    expect(events.find((event) => event.phase === "poll")).toMatchObject({ seq: 1, pending: true, nativeHandoff: true, speech: true, listening: true, pausedForSpeech: false, stoppedByUser: false, hasAttachedClip: true, encodedLength: wav.length });
    expect(events.filter((event) => event.phase === "onwake_entry")).toHaveLength(1);
    expect(events.find((event) => event.phase === "onwake_entry")).toMatchObject({ seq: 1, speech: true, listenerOn: true, handling: false });
    expect(events.find((event) => event.phase === "preblob")).toMatchObject({ seq: 1, outcome: "continue", speech: true, listenerOn: true, handling: true });
    expect(getVoiceDiagnostics().filter((event) => event.stage === "WAKE_DETECTED")).toHaveLength(1);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(bridge.invoke.mock.calls.filter(([command, args]) => command === poll && args?.action === "clip_received")).toHaveLength(1);
    expect(bridge.invoke.mock.calls.filter(([command, args]) => command === poll && args?.action === "turn_complete")).toHaveLength(1);

    const copied = formatSanitizedVoiceLog(getVoiceDiagnostics());
    expect(copied).toContain("HANDOFF_DISPOSITION");
    expect(copied).toContain("phase=poll disposition=dispatch");
    expect(copied).toContain("phase=onwake_entry");
    expect(copied).toContain("phase=preblob outcome=continue");
    expect(JSON.stringify(events)).not.toContain(wav);
    expect(JSON.stringify(events)).not.toContain(sentinelAudio);
    expect(JSON.stringify(events)).not.toContain(sentinelTranscript);
    expect(copied).not.toContain(wav);
    expect(copied).not.toContain(sentinelAudio);
    expect(copied).not.toContain(sentinelTranscript);
    await stop(listener);
  });

  it("records explicit already-handled dedupe for repeated attached polls without redispatch", async () => {
    respondWith([
      { seq: 0, pending: false, nativeHandoff: false, listening: true, stoppedByUser: false, pausedForSpeech: false },
      ...Array.from({ length: 8 }, () => ({ seq: 2, pending: true, nativeHandoff: true, listening: true, stoppedByUser: false, pausedForSpeech: false, preRoll: wav, speech: true })),
    ]);
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "open settings", onCommand });
    listener.start();
    await advance(500);
    await advance(350);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    await advance(700);

    const polls = handoffEvents().filter((event) => event.phase === "poll");
    expect(polls[0]).toMatchObject({ disposition: "dispatch", seq: 2, pending: true, nativeHandoff: true, hasAttachedClip: true });
    expect(polls.some((event) => event.disposition === "pending_handled")).toBe(true);
    expect(handoffEvents().filter((event) => event.phase === "onwake_entry")).toHaveLength(1);
    expect(getVoiceDiagnostics().filter((event) => event.stage === "WAKE_DETECTED")).toHaveLength(1);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(bridge.invoke.mock.calls.filter(([command, args]) => command === poll && args?.action === "clip_received")).toHaveLength(1);
    await stop(listener);
  });

  it("keeps an active native-handoff clip dispatchable while paused and records the live pause flag", async () => {
    respondWith([{ seq: 3, pending: true, nativeHandoff: true, listening: false, pausedForSpeech: true, stoppedByUser: false, preRoll: wav, speech: true }]);
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => false, transcribe: async () => "open settings", onCommand });
    listener.start();
    await advance(500);
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    expect(handoffEvents().find((event) => event.phase === "poll")).toMatchObject({ disposition: "dispatch", pausedForSpeech: true, seq: 3 });
    expect(handoffEvents().find((event) => event.phase === "onwake_entry")).toMatchObject({ seq: 3, speech: true, listenerOn: true, handling: false });
    expect(handoffEvents().find((event) => event.phase === "preblob")).toMatchObject({ seq: 3, outcome: "continue", speech: true, listenerOn: true, handling: true });
    expect(onCommand).toHaveBeenCalledTimes(1);
    await stop(listener);
  });

  it("records busy/cancelled before Blob and preserves native receipt and callback counts", async () => {
    respondWith([{ seq: 1, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false, preRoll: wav, speech: true }]);
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => true, onBusy: async () => false, transcribe: vi.fn(), onCommand });
    listener.start();
    await advance(500);
    expect(handoffEvents().find((event) => event.phase === "poll")).toMatchObject({ disposition: "dispatch", seq: 1 });
    expect(handoffEvents().find((event) => event.phase === "preblob")).toMatchObject({ outcome: "busy_cancelled", seq: 1, speech: true, listenerOn: true });
    expect(getVoiceDiagnostics().filter((event) => event.stage === "WAKE_DETECTED")).toHaveLength(1);
    expect(onCommand).not.toHaveBeenCalled();
    expect(bridge.invoke.mock.calls.filter(([command, args]) => command === poll && args?.action === "clip_received")).toHaveLength(0);
    expect(bridge.invoke.mock.calls.filter(([command, args]) => command === poll && args?.action === "turn_complete")).toHaveLength(1);
    await stop(listener);
  });

  it("records no_speech for an attached native clip whose capture reports speech=false", async () => {
    respondWith([{ seq: 3, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false, preRoll: wav, speech: false }]);
    const transcribe = vi.fn();
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => false, transcribe, onCommand });
    listener.start();
    await advance(500);
    expect(handoffEvents().find((event) => event.phase === "poll")).toMatchObject({ disposition: "dispatch", seq: 3, speech: false });
    expect(handoffEvents().find((event) => event.phase === "preblob")).toMatchObject({ outcome: "no_speech", seq: 3, speech: false, listenerOn: true });
    expect(transcribe).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
    expect(bridge.invoke.mock.calls.filter(([command, args]) => command === poll && args?.action === "clip_received")).toHaveLength(0);
    await stop(listener);
  });

  it("records listener_stopped if the listener turns off while onBusy is pending", async () => {
    let finishBusy!: (value: boolean) => void;
    respondWith([{ seq: 1, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false, preRoll: wav, speech: true }]);
    const onCommand = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => true, onBusy: () => new Promise((resolve) => { finishBusy = resolve; }), transcribe: vi.fn(), onCommand });
    listener.start();
    await advance(500);
    expect(handoffEvents().filter((event) => event.phase === "onwake_entry")).toHaveLength(1);
    listener.stop();
    finishBusy(true);
    await advance(0);
    expect(handoffEvents().find((event) => event.phase === "preblob")).toMatchObject({ outcome: "listener_stopped", seq: 1, speech: true, listenerOn: false });
    expect(onCommand).not.toHaveBeenCalled();
    await stop(listener);
  });
});
