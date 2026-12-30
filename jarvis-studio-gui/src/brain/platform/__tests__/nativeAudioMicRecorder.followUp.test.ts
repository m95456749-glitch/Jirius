/* Test-only: the REAL NativeAudioMicRecorder (production adapter) over the Tauri invoke transport.
 * Only `@tauri-apps/api/core` is replaced by a native transport simulator that answers the
 * PhonePlugin capture commands (start_capture / poll_capture / stop_capture / cancel_capture) with the
 * same request and response shapes the Kotlin plugin returns. The simulator clock is virtual (fake timers);
 * native delays are the injected latencies. This is NOT the Kotlin code and NOT device evidence.
 * The JS idle timer lives in useVoice.js and is NOT executed here; the moment start() resolves is
 * recorded as the point where useVoice would arm its timer. Timeline entries hold state and timing only:
 * no audio bytes, transcripts or payloads are written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sim = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; t: number }>,
  startDelayMs: 0,
  startError: "" as string,
  firstFrameDelayMs: 0,
  speechFromReadyMs: null as number | null,
  speechMs: 0,
  stopDelayMs: 0,
  readyAt: -1,
  firstFrameAt: -1,
  endAt: -1,
  speechDetected: false,
  stopCount: 0,
  ended: false,
  invoke: null as unknown as (cmd: string, args: unknown) => Promise<unknown>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: unknown) => sim.invoke(cmd, args),
}));

import { NativeAudioMicRecorder } from "../nativeSpeech";

const TRAILING_SILENCE_MS = 1_500; // AudioCapturePolicy.kt:89 on this baseline
const NATIVE_NO_SPEECH_MS = 5_000; // native no-speech window, counted from the first frame

function wav(samples: number): Uint8Array {
  const sampleRate = 16_000;
  const dataBytes = samples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, dataBytes, true);
  return new Uint8Array(buf);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const now = () => Date.now();

function installNative() {
  sim.invoke = async (cmd: string, args: unknown) => {
    sim.calls.push({ cmd, t: now() });
    if (cmd === "plugin:phone|start_capture") {
      await wait(sim.startDelayMs);
      if (sim.startError)
        return { ok: false, id: (args as { id: string }).id, error: sim.startError };
      sim.readyAt = now();
      sim.firstFrameAt = sim.readyAt + sim.firstFrameDelayMs;
      sim.speechDetected = sim.speechFromReadyMs !== null && sim.speechMs > 0;
      sim.endAt = sim.speechDetected
        ? sim.readyAt + sim.speechFromReadyMs! + sim.speechMs + TRAILING_SILENCE_MS
        : sim.firstFrameAt + NATIVE_NO_SPEECH_MS;
      sim.ended = false;
      return { ok: true, id: (args as { id: string }).id, done: false, listening: true };
    }
    if (cmd === "plugin:phone|poll_capture") {
      if (sim.readyAt < 0) return { ok: false, id: "", error: "Capture session not found." };
      const done = now() >= sim.endAt;
      if (done) sim.ended = true;
      return {
        ok: true,
        id: (args as { id: string }).id,
        done,
        listening: !done,
        speech: done ? sim.speechDetected : false,
        error: "",
      };
    }
    if (cmd === "plugin:phone|stop_capture") {
      sim.stopCount++;
      await wait(sim.stopDelayMs);
      const samples = sim.speechDetected ? Math.round(sim.speechMs * 16) : 0;
      const audio = sim.speechDetected ? toBase64(wav(samples)) : "";
      return {
        ok: true,
        id: (args as { id: string }).id,
        done: true,
        speech: sim.speechDetected,
        audio,
        error: "",
      };
    }
    if (cmd === "plugin:phone|cancel_capture") {
      return { ok: true, id: (args as { id: string }).id, done: true };
    }
    throw new Error(`unexpected command in capture contract: ${cmd}`);
  };
}

function resetNative() {
  sim.calls = [];
  sim.startDelayMs = 0;
  sim.startError = "";
  sim.firstFrameDelayMs = 0;
  sim.speechFromReadyMs = null;
  sim.speechMs = 0;
  sim.stopDelayMs = 0;
  sim.readyAt = -1;
  sim.firstFrameAt = -1;
  sim.endAt = -1;
  sim.speechDetected = false;
  sim.stopCount = 0;
  sim.ended = false;
}

// Node-only runtime access without Node typings (this tsconfig has "types": []).
type NodeFs = {
  mkdirSync(p: string, o: { recursive: boolean }): void;
  writeFileSync(p: string, d: string): void;
};
const nodeProcess = (
  globalThis as unknown as {
    process?: {
      env?: Record<string, string | undefined>;
      getBuiltinModule?: (id: string) => unknown;
    };
  }
).process;
const nodeFs = nodeProcess?.getBuiltinModule?.("node:fs") as NodeFs | undefined;
const outDir = nodeProcess?.env?.JS_RESULTS_DIR || "js-results";

/** Standard base64 for a byte array, without Node's Buffer. */
function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const timelines: string[] = [];
function record(label: string, lines: string[]) {
  timelines.push(`== ${label}`, ...lines, "");
  if (!nodeFs) return;
  nodeFs.mkdirSync(outDir, { recursive: true });
  nodeFs.writeFileSync(`${outDir}/timeline.txt`, timelines.join("\n"));
}
const rel = (t: number, origin: number) => `${String(t - origin).padStart(6)}ms`;

beforeEach(() => {
  vi.useFakeTimers();
  resetNative();
  installNative();
});
afterEach(() => {
  vi.useRealTimers();
});

async function startAndTrack(mic: NativeAudioMicRecorder, origin: number, lines: string[]) {
  lines.push(`${rel(now(), origin)} JS start() requested -> invoke start_capture`);
  const started = mic.start({
    onReady: () => lines.push(`${rel(now(), origin)} JS onReady callback`),
  });
  return started;
}

describe("NativeAudioMicRecorder over the native capture contract", () => {
  it("resolves start() only at native READY; the native 5 s window counts from the first frame", async () => {
    sim.startDelayMs = 120;
    sim.firstFrameDelayMs = 300;
    const mic = new NativeAudioMicRecorder();
    const lines: string[] = [];
    const origin = now();
    const ended: Array<{ heard: boolean }> = [];
    const started = startAndTrack(mic, origin, lines);
    await vi.advanceTimersByTimeAsync(120);
    await started;
    const resolvedAt = now();
    lines.push(
      `${rel(resolvedAt, origin)} JS start() resolved (READY observed; useVoice would arm idle timer here)`,
    );
    mic.onSpeechEnd((end) => {
      ended.push(end);
      lines.push(`${rel(now(), origin)} JS onEnd heard=${end.heard}`);
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sim.readyAt).toBeGreaterThanOrEqual(origin);
    expect(resolvedAt).toBeGreaterThanOrEqual(sim.readyAt); // no JS timer before READY
    expect(ended).toHaveLength(1);
    expect(ended[0].heard).toBe(false);
    const endAfterReady = sim.endAt - sim.readyAt;
    lines.push(
      `native: READY ${rel(sim.readyAt, origin)}, first frame ${rel(sim.firstFrameAt, origin)}, end ${rel(sim.endAt, origin)}`,
    );
    expect(endAfterReady - sim.firstFrameDelayMs).toBe(NATIVE_NO_SPEECH_MS);
    record("A silence after READY (startDelay 120ms, firstFrame +300ms)", lines);
  });

  it("does not poll before READY when native start is slow; poll starts only after start() resolves", async () => {
    sim.startDelayMs = 800;
    sim.firstFrameDelayMs = 200;
    const mic = new NativeAudioMicRecorder();
    const lines: string[] = [];
    const origin = now();
    const started = startAndTrack(mic, origin, lines);
    await vi.advanceTimersByTimeAsync(799);
    const pollsBeforeReady = sim.calls.filter((c) => c.cmd.endsWith("poll_capture")).length;
    expect(pollsBeforeReady).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await started;
    lines.push(`${rel(now(), origin)} JS start() resolved`);
    await vi.advanceTimersByTimeAsync(100);
    const firstPoll = sim.calls.find((c) => c.cmd.endsWith("poll_capture"));
    expect(firstPoll).toBeDefined();
    expect(firstPoll!.t).toBeGreaterThanOrEqual(sim.readyAt);
    lines.push(`${rel(firstPoll!.t, origin)} first poll_capture (after READY)`);
    mic.onSpeechEnd(() => {
      lines.push(`${rel(now(), origin)} JS onEnd`);
    });
    await vi.advanceTimersByTimeAsync(7_000);
    record("B slow native start (startDelay 800ms)", lines);
  });

  it("start failure rejects, offers no end, and does not lock ownership for a fresh start", async () => {
    sim.startError = "AudioRecord busy";
    const mic = new NativeAudioMicRecorder();
    const lines: string[] = [];
    const origin = now();
    const firstStart = mic.start().then(
      () => "resolved",
      (e: Error) => `rejected: ${e.message}`,
    );
    await vi.advanceTimersByTimeAsync(10);
    const first = await firstStart;
    lines.push(`${rel(now(), origin)} first start -> ${first}`);
    expect(first).toBe("rejected: AudioRecord busy");
    expect(sim.calls.filter((c) => c.cmd.endsWith("poll_capture"))).toHaveLength(0);
    sim.startError = "";
    const second = new NativeAudioMicRecorder();
    const secondStart = second.start().then(
      () => "resolved",
      (e: Error) => `rejected: ${e.message}`,
    );
    await vi.advanceTimersByTimeAsync(10);
    const secondResult = await secondStart;
    lines.push(`${rel(now(), origin)} fresh start -> ${secondResult}`);
    expect(secondResult).toBe("resolved");
    record("C startup failure then fresh start", lines);
  });

  for (const speechAtMs of [0, 100, 500]) {
    it(`speech starting ${speechAtMs} ms after READY yields one clip with a valid WAV`, async () => {
      sim.startDelayMs = 50;
      sim.firstFrameDelayMs = 0;
      sim.speechFromReadyMs = speechAtMs;
      sim.speechMs = 900;
      const mic = new NativeAudioMicRecorder();
      const lines: string[] = [];
      const origin = now();
      const started = startAndTrack(mic, origin, lines);
      await vi.advanceTimersByTimeAsync(50);
      await started;
      const ends: Array<{ heard: boolean }> = [];
      mic.onSpeechEnd((end) => ends.push(end));
      await vi.advanceTimersByTimeAsync(speechAtMs + 900 + TRAILING_SILENCE_MS + 500);
      lines.push(
        `native: READY ${rel(sim.readyAt, origin)}, speech ${speechAtMs}ms after READY for 900ms, end ${rel(sim.endAt, origin)}`,
      );
      expect(ends).toHaveLength(1);
      expect(ends[0].heard).toBe(true);
      const stopP = mic.stop();
      await vi.advanceTimersByTimeAsync(10);
      const blob = await stopP;
      expect(sim.stopCount).toBe(1);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
      expect(new TextDecoder().decode(bytes.slice(8, 12))).toBe("WAVE");
      expect(bytes.byteLength).toBeGreaterThan(44);
      lines.push(`JS stop() -> one WAV, ${bytes.byteLength} bytes (RIFF/WAVE header verified)`);
      record(`D speech ${speechAtMs}ms after READY`, lines);
    });
  }

  it("delayed stop does not duplicate onEnd or the stop call", async () => {
    sim.startDelayMs = 0;
    sim.firstFrameDelayMs = 0;
    sim.speechFromReadyMs = 0;
    sim.speechMs = 500;
    sim.stopDelayMs = 500;
    const mic = new NativeAudioMicRecorder();
    const lines: string[] = [];
    const origin = now();
    const started = startAndTrack(mic, origin, lines);
    await vi.advanceTimersByTimeAsync(10);
    await started;
    let endCount = 0;
    mic.onSpeechEnd(() => {
      endCount++;
    });
    await vi.advanceTimersByTimeAsync(3_000);
    const stopP = mic.stop();
    await vi.advanceTimersByTimeAsync(600);
    await stopP;
    expect(endCount).toBe(1);
    expect(sim.stopCount).toBe(1);
    lines.push(`onEnd count=${endCount}, stop calls=${sim.stopCount}`);
    record("E delayed native stop", lines);
  });
});
