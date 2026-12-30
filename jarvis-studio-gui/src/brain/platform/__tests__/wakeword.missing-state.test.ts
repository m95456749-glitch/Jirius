import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), add: vi.fn(async () => ({ unregister: async () => {} })) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, addPluginListener: bridge.add }));
vi.mock("../../tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../stt", () => ({ transcribe: vi.fn(), isNoiseTranscript: () => false }));

import { WakeWordListener } from "../wakeword";
import { formatSanitizedVoiceLog, getVoiceDiagnostics, resetVoiceDiagnosticsForTests } from "../voiceDiagnostics";

// A real, well-formed 16-bit mono PCM WAV, base64 encoded (no audio content is ever logged).
function validWavBase64(): string {
  const samples = 160;
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples * 2, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples * 2, true);
  let bin = ""; new Uint8Array(buf).forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
const WAV = validWavBase64();
const SENTINEL = "SENTINEL_MISSING_STATE_DO_NOT_LOG";
const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await Promise.resolve(); };

type Poll = Record<string, unknown>;
let lastCommands: Array<[string, unknown]> = [];

// Scripted native responses: each poll_wake_word state call consumes the next step (last step repeats).
// ACK calls (poll_wake_word with an action) and debug traces are answered but not treated as state polls.
function script(steps: Poll[]) {
  let i = 0;
  bridge.invoke.mockImplementation(async (command: string, args?: { action?: string }) => {
    lastCommands.push([command, args ?? null]);
    if (command === "plugin:phone|start_wake_word") return { ok: true };
    if (command === "plugin:phone|companion") return { tier: "normal" };
    if (command === "plugin:phone|wake_debug_trace") return {};
    if (command === "plugin:phone|poll_wake_word" && args?.action) return { ok: true, summary: "ack" };
    const step = steps[Math.min(i, steps.length - 1)];
    i++;
    return step;
  });
}

async function run(steps: Poll[], ticks: number) {
  lastCommands = [];
  script(steps);
  const onCommand = vi.fn();
  const transcribe = vi.fn(async () => "Hey Nex, open settings");
  const listener = new WakeWordListener({ isBusy: () => false, transcribe, onCommand });
  listener.start();
  for (let t = 0; t < ticks; t++) await advance(t === 0 ? 500 : 350);
  listener.stop();
  await advance(0);
  return { onCommand, transcribe };
}

const missingFor = (seq: number) => getVoiceDiagnostics().filter((e) => e.stage === "CLIP_POLL_MISSING" && e.turnId === String(seq));
const baseline = { seq: 0, pending: false, nativeHandoff: false, listening: true, pausedForSpeech: false, stoppedByUser: false };

beforeEach(() => { vi.useFakeTimers(); resetVoiceDiagnosticsForTests(); bridge.invoke.mockReset(); lastCommands = []; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllTimers(); });

describe("CLIP_POLL_MISSING pre-gate native state (observation only)", () => {
  it("pending paused Missing with nativeHandoff=false records explicit false, boolean type and the pre-gate sequence state", async () => {
    const r = await run([baseline, { seq: 1, pending: true, nativeHandoff: false, listening: false, pausedForSpeech: true, stoppedByUser: false }], 5);
    const events = missingFor(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      stage: "CLIP_POLL_MISSING", status: "empty", reasonCode: "clip_missing",
      pending: true, nativeHandoff: false, nativeHandoffType: "boolean",
      listening: false, pausedForSpeech: true, stoppedByUser: false,
      listenerOn: true, handling: false, lastSeq: 0, pendingHandledSeq: -1, waitingForClipSeq: null,
    });
    // Baseline seq=0 Missing is not a positive-seq event and carries no pre-gate fields.
    const zero = getVoiceDiagnostics().find((e) => e.stage === "CLIP_POLL_MISSING" && e.turnId === "0");
    expect(zero?.nativeHandoffType).toBeUndefined();
    // Observation only: nothing dispatched, no STT, no clip receipt.
    expect(r.onCommand).not.toHaveBeenCalled();
    expect(r.transcribe).not.toHaveBeenCalled();
    expect(lastCommands.some(([, a]) => (a as { action?: string } | null)?.action === "clip_received")).toBe(false);
  });

  it("nativeHandoff=true Missing is recorded distinctly as true, before any clip wait is armed", async () => {
    await run([baseline, { seq: 1, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false }], 4);
    const [event] = missingFor(1);
    expect(event).toMatchObject({ nativeHandoff: true, nativeHandoffType: "boolean", pending: true, waitingForClipSeq: null, lastSeq: 0 });
    expect(event.nativeHandoff).not.toBe(false);
  });

  it("an absent nativeHandoff field is reported as type undefined and never presented as false", async () => {
    // First positive-seq poll is the baseline; the pre-gate lastSeq is still -1 at record time.
    await run([{ seq: 1, pending: false, listening: true }], 4);
    const [event] = missingFor(1);
    expect(event.nativeHandoffType).toBe("undefined");
    expect(event.nativeHandoff).toBeUndefined();
    expect(event.lastSeq).toBe(-1);
    const line = formatSanitizedVoiceLog(getVoiceDiagnostics()).split("\n").find((l) => l.includes("CLIP_POLL_MISSING") && l.includes("nativeHandoffType=undefined"));
    expect(line).toBeDefined();
    expect(line).toContain("nativeHandoff=absent");
    expect(line).toContain("nativeHandoffType=undefined");
    expect(line).not.toContain("nativeHandoff=false");
  });

  it("extends the existing event only: repeated identical Missing polls create no extra events", async () => {
    await run([baseline, { seq: 1, pending: true, nativeHandoff: false, listening: false, pausedForSpeech: true, stoppedByUser: false }], 10);
    expect(missingFor(1)).toHaveLength(1);
  });

  it("normal unpaused Missing -> Attached dispatch is unchanged and Attached carries no pre-gate fields", async () => {
    const r = await run([
      baseline,
      { seq: 1, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false },
      { seq: 1, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false, preRoll: WAV, speech: true },
      { seq: 1, pending: true, nativeHandoff: true, listening: true, pausedForSpeech: false, stoppedByUser: false, preRoll: WAV, speech: true },
    ], 8);
    expect(r.onCommand).toHaveBeenCalledTimes(1);
    expect(r.transcribe).toHaveBeenCalledTimes(1);
    const attached = getVoiceDiagnostics().filter((e) => e.stage === "CLIP_POLL_ATTACHED" && e.turnId === "1");
    expect(attached).toHaveLength(1);
    expect(attached[0].nativeHandoffType).toBeUndefined();
    expect(attached[0].pending).toBeUndefined();
    expect(getVoiceDiagnostics().some((e) => e.stage === "HANDOFF_DISPOSITION" && e.phase === "poll" && e.disposition === "dispatch")).toBe(true);
    expect(lastCommands.filter(([, a]) => (a as { action?: string } | null)?.action === "clip_received")).toHaveLength(1);
  });

  it("Copy output carries the safe fields and no payload, transcript, token or audio sentinel", async () => {
    await run([baseline, { seq: 1, pending: true, nativeHandoff: false, listening: false, pausedForSpeech: true, stoppedByUser: false, transcript: SENTINEL, token: SENTINEL, apiKey: SENTINEL, audio: SENTINEL }], 4);
    const copied = formatSanitizedVoiceLog(getVoiceDiagnostics());
    const line = copied.split("\n").find((l) => l.includes("CLIP_POLL_MISSING") && l.includes("nativeHandoffType=boolean"));
    expect(line).toBeDefined();
    expect(line).toContain("pending=true");
    expect(line).toContain("nativeHandoff=false");
    expect(line).toContain("pausedForSpeech=true");
    expect(line).toContain("lastSeq=0");
    expect(line).toContain("pendingHandledSeq=-1");
    expect(line).toContain("waitingForClipSeq=none");
    expect(line).toContain("reason=clip_missing");
    expect(copied).not.toContain(SENTINEL);
    expect(JSON.stringify(getVoiceDiagnostics())).not.toContain(SENTINEL);
  });
});
