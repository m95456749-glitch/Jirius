/**
 * Wake word: stuck-listener recovery, and the one-clip command flow.
 *
 * Recovery was prompted by "after a timer is set, NEX stopped responding to Hey
 * Jarvis." The obvious mechanism (the Clock intent stealing foreground, so the microphone
 * foreground-service resume is refused) was measured on-device and RULED OUT —
 * EXTRA_SKIP_UI keeps NEX topResumedActivity and polling never pauses. The trigger is
 * still unidentified, so these tests pin the property that makes the symptom survivable
 * whatever causes it: the listener must never stay wedged.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const listenerMock = vi.hoisted(() => ({
  add: vi.fn(),
  handlers: [] as Array<(payload?: unknown) => void>,
  unregister: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
  addPluginListener: (...a: unknown[]) => listenerMock.add(...a),
}));
vi.mock("../tools/httpClient", () => ({ inTauri: () => true, platformFetch: () => fetch }));
vi.mock("./stt", () => ({
  transcribe: vi.fn(async () => "set a timer"),
  isNoiseTranscript: (t: string) => /^thank you\.?$/i.test(t),
}));

import {
  commandAfterWake,
  commandFromWakeTranscript,
  heardWakePhrase,
  normalizeWakeSensitivity,
  setWakeSensitivity,
  WakeWordListener,
} from "./wakeword";

/** Drive the listener's private poll loop deterministically. */
function pollOf(l: WakeWordListener): () => Promise<void> {
  return (l as unknown as { poll: () => Promise<void> }).poll.bind(l);
}
function startCalls() {
  return invokeMock.mock.calls.filter(([command]) => command === "plugin:phone|start_wake_word");
}
function requestStartOf(l: WakeWordListener): (resetUserStop?: boolean) => Promise<boolean> {
  return (
    l as unknown as {
      requestNativeStart: (resetUserStop?: boolean) => Promise<boolean>;
    }
  ).requestNativeStart.bind(l);
}
function setHandling(l: WakeWordListener, on: boolean, since: number): void {
  const priv = l as unknown as { handling: boolean; handlingSince: number };
  priv.handling = on;
  priv.handlingSince = since;
}

function makeListener() {
  const onError = vi.fn();
  const l = new WakeWordListener({
    isBusy: () => false,
    onCommand: vi.fn(),
    onError,
  });
  (l as unknown as { on: boolean }).on = true;
  return { l, onError };
}

beforeEach(() => {
  invokeMock.mockReset();
  listenerMock.handlers.length = 0;
  listenerMock.unregister.mockClear();
  listenerMock.add.mockReset();
  listenerMock.add.mockImplementation(async (_plugin: string, _event: string, handler: (payload?: unknown) => void) => {
    listenerMock.handlers.push(handler);
    return { unregister: listenerMock.unregister };
  });
  invokeMock.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) =>
    command === "plugin:phone|start_wake_word"
      ? { ok: true, summary: "listening" }
      : args?.action
        ? { ok: args.seq !== undefined && args.seq > 0, summary: "sequence-scoped test ACK" }
        : { seq: 0, listening: true },
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("stuck-listener recovery", () => {
  it("frees a listener wedged mid-command and restarts the engine", async () => {
    // The failure this guards: `handling` set, then something never returns. Before
    // the fix, poll() early-returned on it forever and the engine was never restarted.
    const { l, onError } = makeListener();
    setHandling(l, true, Date.now() - 60_000); // wedged for longer than a whole cycle
    await pollOf(l)();

    expect((l as unknown as { handling: boolean }).handling).toBe(false);
    expect(startCalls()[0]).toEqual(["plugin:phone|start_wake_word", { resetUserStop: false }]);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/stuck/i));
  });

  it("leaves a normally-running command alone", async () => {
    const { l, onError } = makeListener();
    setHandling(l, true, Date.now() - 1_000); // mid-command, perfectly healthy
    await pollOf(l)();

    expect((l as unknown as { handling: boolean }).handling).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|start_wake_word");
    expect(onError).not.toHaveBeenCalled();
  });

  it("stops waiting for a clip the bridge never delivers", async () => {
    vi.useFakeTimers();
    invokeMock.mockImplementation(() => new Promise(() => {})); // every reply dropped
    const { l } = makeListener();
    const fetchClip = (l as unknown as { fetchClip: () => Promise<unknown> }).fetchClip.bind(l);
    const pending = fetchClip();
    // Past CLIP_WAIT_MS (19 s) plus the last poll's own 3 s bound.
    await vi.advanceTimersByTimeAsync(25_000);
    await expect(pending).resolves.toBeUndefined();
  });
});

describe("native wake recovery", () => {
  it("delivers a pending wake even when the first poll establishes its sequence baseline", async () => {
    const { l } = makeListener();
    const onWake = vi
      .spyOn(l as unknown as { onWake: (clip?: unknown) => Promise<void> }, "onWake")
      .mockResolvedValue(undefined);
    invokeMock.mockResolvedValue({ seq: 7, listening: true, pending: true });

    await pollOf(l)();
    await pollOf(l)();

    expect((l as unknown as { lastSeq: number }).lastSeq).toBe(7);
    expect(onWake).toHaveBeenCalledTimes(1);
    expect(onWake).toHaveBeenCalledWith(undefined, 7);
  });

  it("delivers a pending wake that appears after the first baseline poll", async () => {
    const { l } = makeListener();
    const onWake = vi
      .spyOn(l as unknown as { onWake: (clip?: unknown) => Promise<void> }, "onWake")
      .mockResolvedValue(undefined);
    const states = [
      { seq: 4, listening: true, pending: false },
      { seq: 5, listening: true, pending: true },
    ];
    invokeMock.mockImplementation(async (command: string) =>
      command === "plugin:phone|poll_wake_word" ? states.shift() : undefined,
    );

    await pollOf(l)();
    await pollOf(l)();

    expect(onWake).toHaveBeenCalledTimes(1);
    expect((l as unknown as { lastSeq: number }).lastSeq).toBe(5);
  });

  it("does not restart after the user stops listening from the notification", async () => {
    const { l } = makeListener();
    invokeMock.mockResolvedValue({
      seq: 2,
      listening: false,
      pending: false,
      stoppedByUser: true,
    });

    await pollOf(l)();

    expect(startCalls()).toHaveLength(0);
  });

  it("single-flights native starts", async () => {
    const { l } = makeListener();
    let finish!: (result: { ok: boolean; summary: string }) => void;
    invokeMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const request = requestStartOf(l);

    const first = request(false);
    const second = request(false);
    await Promise.resolve();

    expect(second).toBe(first);
    expect(startCalls()).toHaveLength(1);
    expect(startCalls()[0]).toEqual(["plugin:phone|start_wake_word", { resetUserStop: false }]);
    finish({ ok: true, summary: "listening" });
    await expect(first).resolves.toBe(true);
  });

  it("backs off failed retries and clears the backoff only for an explicit foreground start", async () => {
    vi.useFakeTimers();
    const { l } = makeListener();
    invokeMock.mockResolvedValue({ ok: false, summary: "service recovering" });
    const request = requestStartOf(l);

    await expect(request(false)).resolves.toBe(false);
    await expect(request(false)).resolves.toBe(false);
    expect(startCalls()).toHaveLength(1);
    expect(startCalls()[0]).toEqual(["plugin:phone|start_wake_word", { resetUserStop: false }]);

    await vi.advanceTimersByTimeAsync(500);
    await expect(request(false)).resolves.toBe(false);
    expect(startCalls()).toHaveLength(2);

    await expect(request(true)).resolves.toBe(false);
    expect(startCalls()).toHaveLength(3);
    expect(startCalls()[2]).toEqual(["plugin:phone|start_wake_word", { resetUserStop: true }]);
  });
});

describe("commandFromWakeTranscript", () => {
  it("accepts non-empty ASR text without wake words only for a native handoff", () => {
    expect(commandFromWakeTranscript("امروز هوا در تهران چطوره؟", true)).toBe("امروز هوا در تهران چطوره؟");
    expect(commandFromWakeTranscript("you know how it got one task down to 8 seconds")).toBeNull();
  });

  it("still strips the wake phrase and rejects blank text", () => {
    expect(commandFromWakeTranscript("نکس امروز هوا چطوره؟", true)).toBe("امروز هوا چطوره؟");
    expect(commandFromWakeTranscript("   ", true)).toBeNull();
  });
});

describe("commandAfterWake", () => {
  it("is what follows the last 'Hey Nex' — talk before it in the pre-roll is dropped", () => {
    expect(commandAfterWake("Hey Nex, open YouTube.")).toBe("open YouTube.");
    expect(commandAfterWake("so anyway. Hey Nex what's the time")).toBe("what's the time");
    expect(commandAfterWake("Hey Nex. Hey Nex, pause")).toBe("pause");
    expect(commandAfterWake("Hey Nex.")).toBe("");
  });

  it("is null when the clip has no wake phrase — a false wake", () => {
    expect(commandAfterWake("you know how it got one task down to 8 seconds")).toBeNull();
    expect(commandAfterWake("my Jarvis app is fast")).toBeNull();
    expect(commandAfterWake("Jarvis is the app I'm building")).toBeNull();
    expect(commandAfterWake("Jarvis can send messages")).toBeNull();
    expect(commandAfterWake("Travis is on the phone")).toBeNull();
  });
});

describe("wake sensitivity settings", () => {
  it.each([
    [undefined, 60],
    [NaN, 60],
    [Infinity, 60],
    [-5, 0],
    [110, 100],
    [42.6, 43],
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeWakeSensitivity(input)).toBe(expected);
  });

  it("waits for the native result and passes a bounded integer", async () => {
    invokeMock.mockResolvedValue({ ok: true, summary: "Saved" });
    await setWakeSensitivity(105);
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|set_wake_sensitivity", { level: 100 });
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|start_wake_word");
  });

  it("reports a native refusal instead of claiming the value was saved", async () => {
    invokeMock.mockResolvedValue({ ok: false, summary: "Storage unavailable" });
    await expect(setWakeSensitivity(60)).rejects.toThrow("Storage unavailable");
    invokeMock.mockRejectedValue(new Error("Bridge unavailable"));
    await expect(setWakeSensitivity(60)).rejects.toThrow("Bridge unavailable");
  });
});

describe("heardWakePhrase", () => {
  it("accepts how Whisper writes a spoken 'Hey Nex'", () => {
    for (const t of [
      "Hey Nex.",
      "Nex",
      "Neks",
      "نکس",
      "سلام نکس",
      "نکس بیدار شو",
      "so anyway. Hey NEX",
    ]) {
      expect(heardWakePhrase(t), t).toBe(true);
    }
  });

  it("rejects conversation, including talk ABOUT Jarvis", () => {
    // The 2026-09-26 false wake came while the user was describing JARVIS to someone.
    for (const t of [
      "",
      "Thank you.",
      "my Jarvis app got one task down to 8 seconds",
      "Jarvis is the app I'm building",
      "you know how it got faster",
      "the harvest is late",
      "it's a Jarvis clone",
      "Jarvis.",
      "جیریوس برنامه من است",
    ]) {
      expect(heardWakePhrase(t), t).toBe(false);
    }
  });

  it("rejects retired Jarvis wake phrases", () => {
    for (const t of ["Hey Jarvis", "های جیریوس", "هِی جیریوس", "هی جیریوس"]) {
      expect(heardWakePhrase(t), t).toBe(false);
    }
  });
});

describe("commandAfterWake (Persian)", () => {
  it("returns the Persian command after the Persian wake phrase", () => {
    expect(commandAfterWake("سلام نکس چراغ را روشن کن")).toBe("چراغ را روشن کن");
    expect(commandAfterWake("سلام نکس، زمان‌سنج پنج دقیقه")).toBe("زمان‌سنج پنج دقیقه");
  });

  it("still prefers the LAST wake phrase, English or Persian", () => {
    expect(commandAfterWake("Hey Nex. سلام نکس پاسخ بده")).toBe("پاسخ بده");
    expect(commandAfterWake("سلام نکس. Hey Nex, open YouTube.")).toBe("open YouTube.");
  });

  it("rejects a bare Persian name with no greeting", () => {
    expect(commandAfterWake("جیریوس برنامه من است")).toBeNull();
  });
});

describe("stage-aware stuck watchdog (valid long assistant turn)", () => {
  const WAV = btoa("RIFF....WAVEfmt "); // any bytes: the recogniser is mocked
  // busy is false at wake time (else onWake cancels the wake) and becomes true when the
  // command is delivered: that is the assistant turn holding busy for its whole length.
  function delivering(opts: { busy: boolean; command: () => Promise<void | boolean> }) {
    const onError = vi.fn();
    const state = { busy: false };
    const onCommand = vi.fn(() => {
      state.busy = opts.busy;
      return opts.command();
    });
    const l = new WakeWordListener({
      isBusy: () => state.busy,
      onCommand,
      onError,
      transcribe: vi.fn(async () => "Hey Nex, open YouTube."),
    });
    (l as unknown as { on: boolean }).on = true;
    return { l, onError, onCommand };
  }
  // A sequenced native clip: completion goes through turn_complete, not the legacy start path.
  const wakeOnce = (l: WakeWordListener) =>
    (l as unknown as { onWake: (c: unknown) => Promise<void> }).onWake({ wav: WAV, speech: true, nativeHandoff: true, seq: 9 });
  const restarts = () => startCalls().length;

  it("a valid assistant reply longer than 45 s is not reported stuck and not restarted", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const { l, onError } = delivering({
      busy: true, // the assistant turn holds busy for its whole length
      command: () => new Promise<void>((resolve) => { finish = resolve; }),
    });
    const done = wakeOnce(l);
    await vi.advanceTimersByTimeAsync(100); // reach onCommand
    await vi.advanceTimersByTimeAsync(46_000);
    await pollOf(l)();
    expect(restarts()).toBe(0);
    expect(onError).not.toHaveBeenCalledWith(expect.stringMatching(/stuck/i));
    expect((l as unknown as { handling: boolean }).handling).toBe(true);
    // The delayed reply settles: the next wake works (follow-up path ready again).
    finish();
    await vi.advanceTimersByTimeAsync(10);
    await done;
    expect((l as unknown as { handling: boolean }).handling).toBe(false);
    expect(onError).not.toHaveBeenCalledWith(expect.stringMatching(/stuck/i));
  });

  it("a delivery that never settles while nothing is busy is still recovered by the bounded restart", async () => {
    vi.useFakeTimers();
    const { l, onError } = delivering({ busy: false, command: () => new Promise<void>(() => {}) });
    void wakeOnce(l);
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(46_000);
    await pollOf(l)();
    expect(restarts()).toBe(1);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/stuck/i));
    expect((l as unknown as { handling: boolean }).handling).toBe(false);
  });

  it("a rejected assistant delivery releases ownership once and reports no stuck state", async () => {
    vi.useFakeTimers();
    const { l, onError } = delivering({ busy: true, command: async () => { throw new Error("assistant failed"); } });
    const done = wakeOnce(l).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    await done;
    await pollOf(l)();
    expect((l as unknown as { handling: boolean }).handling).toBe(false);
    expect(restarts()).toBe(0);
    expect(onError).not.toHaveBeenCalledWith(expect.stringMatching(/stuck/i));
  });

  it("a stuck STT (never reaches onCommand) is still bounded while busy", async () => {
    vi.useFakeTimers();
    const onCommand = vi.fn();
    const state = { busy: false };
    const l = new WakeWordListener({
      isBusy: () => state.busy,
      onCommand,
      onError: vi.fn(),
      transcribe: vi.fn(() => { state.busy = true; return new Promise<string>(() => {}); }), // STT hangs
    });
    (l as unknown as { on: boolean }).on = true;
    void wakeOnce(l);
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(46_000);
    await pollOf(l)();
    expect(onCommand).not.toHaveBeenCalled();
    // The existing bounded STT timeout (30 s) releases ownership; nothing is delivered.
    expect((l as unknown as { handling: boolean }).handling).toBe(false);
  });
});

describe("the one-clip command", () => {
  const WAV = btoa("RIFF....WAVEfmt "); // any bytes: the recogniser is mocked
  type OnWake = (clip?: { wav: string; speech: boolean; nativeHandoff?: boolean; seq?: number }) => Promise<void>;

  function listen(heard: string | Error, busy?: { onBusy: () => Promise<boolean> }) {
    const onCommand = vi.fn();
    const onError = vi.fn();
    const transcribe = vi.fn(async (_b: Blob, _o?: { prompt?: string }) => {
      if (heard instanceof Error) throw heard;
      return heard;
    });
    const l = new WakeWordListener({
      isBusy: () => Boolean(busy),
      onBusy: busy?.onBusy,
      onCommand,
      onError,
      transcribe,
    });
    (l as unknown as { on: boolean }).on = true;
    const onWake = (l as unknown as { onWake: OnWake }).onWake.bind(l);
    return { onWake, onCommand, onError, transcribe };
  }
  const whenHeard = { heardAt: expect.any(Number), transcribedAt: expect.any(Number) };

  async function run(onWake: OnWake, clip?: { wav: string; speech: boolean; nativeHandoff?: boolean; seq?: number }) {
    vi.useFakeTimers();
    const done = onWake(clip);
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
  }

  it("keeps a one-breath command whole, from one transcription", async () => {
    const { onWake, onCommand, transcribe } = listen("Hey Nex, open YouTube.");
    await run(onWake, { wav: WAV, speech: true });
    // With when it was heard: that also marks the request as said aloud (useVoice).
    expect(onCommand).toHaveBeenCalledWith("open YouTube.", whenHeard);
    expect(transcribe).toHaveBeenCalledTimes(1);
    // The hint is the name alone: the command prompt names "Hey NEX", and Whisper can
    // echo its prompt on noise — which would pass every false wake.
    const [blob, o] = transcribe.mock.calls[0]!;
    expect(o).toEqual({ prompt: "سلام نکس، گفتگوی فارسی با املای دقیق.", signal: expect.any(AbortSignal) });
    expect(blob.type).toBe("audio/wav");
  });

  it("drops a wake whose clip was conversation", async () => {
    const { onWake, onCommand } = listen("you know how it got one task down to 8 seconds");
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("never sends a clip with nothing said after the wake to the recogniser", async () => {
    const { onWake, onCommand, transcribe } = listen("Hey Nex.");
    await run(onWake, { wav: WAV, speech: false });
    expect(transcribe).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("drops a wake followed only by a silence hallucination", async () => {
    const { onWake, onCommand } = listen("Hey Nex. Thank you.");
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("reports a failed transcription instead of acting on a guess", async () => {
    const { onWake, onCommand, onError } = listen(new Error("Groq STT 503"));
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/503/));
  });

  it("emits only concise diagnostic stages for a successful clip and keeps full text out of the toast", async () => {
    const messages: string[] = [];
    const wakeWindow = new EventTarget();
    vi.stubGlobal("window", wakeWindow);
    const capture = (event: Event) => messages.push((event as CustomEvent<{ text: string }>).detail.text);
    wakeWindow.addEventListener("nex:wake-diagnostic-toast", capture);
    try {
      const { onWake, onCommand } = listen("Hey Nex, open YouTube.");
      await run(onWake, { wav: WAV, speech: true, nativeHandoff: true, seq: 44 });
      expect(onCommand).toHaveBeenCalledWith("open YouTube.", whenHeard);
      expect(messages[0]).toMatch(/^\\[WAKE 1\\] Clip received: .*handoff=true \\| seq=44$/);
      expect(messages[1]).toBe("[WAKE 3] STT success | textLength=22");
      expect(messages.join(" ")).not.toContain("open YouTube");
    } finally {
      wakeWindow.removeEventListener("nex:wake-diagnostic-toast", capture);
      vi.unstubAllGlobals();
    }
  });

  it("reports empty and rejected STT results using a single result toast", async () => {
    const messages: string[] = [];
    const wakeWindow = new EventTarget();
    vi.stubGlobal("window", wakeWindow);
    const capture = (event: Event) => messages.push((event as CustomEvent<{ text: string }>).detail.text);
    wakeWindow.addEventListener("nex:wake-diagnostic-toast", capture);
    try {
      const empty = listen("");
      await run(empty.onWake, { wav: WAV, speech: true });
      expect(messages.filter((text) => text.startsWith("[WAKE 3]"))).toEqual(["[WAKE 3] STT empty transcript"]);
      messages.length = 0;
      const rejected = listen(new Error("provider unavailable"));
      await run(rejected.onWake, { wav: WAV, speech: true });
      expect(messages.filter((text) => text.startsWith("[WAKE 3]"))).toEqual(["[WAKE 3] STT error: provider unavailable"]);
    } finally {
      wakeWindow.removeEventListener("nex:wake-diagnostic-toast", capture);
      vi.unstubAllGlobals();
    }
  });

  it("reports an unmatched transcript without displaying transcript content", async () => {
    const messages: string[] = [];
    const wakeWindow = new EventTarget();
    vi.stubGlobal("window", wakeWindow);
    const capture = (event: Event) => messages.push((event as CustomEvent<{ text: string }>).detail.text);
    wakeWindow.addEventListener("nex:wake-diagnostic-toast", capture);
    try {
      const { onWake } = listen("private spoken words without wake phrase");
      await run(onWake, { wav: WAV, speech: true });
      expect(messages).toContain("[WAKE 3F] Transcript filtered: wake phrase mismatch");
      expect(messages.join(" ")).not.toContain("private spoken words");
    } finally {
      wakeWindow.removeEventListener("nex:wake-diagnostic-toast", capture);
      vi.unstubAllGlobals();
    }
  });

  it("keeps the command flowing if diagnostic toast dispatch throws", async () => {
    const wakeWindow = new EventTarget();
    vi.stubGlobal("window", wakeWindow);
    const dispatch = vi.spyOn(wakeWindow, "dispatchEvent").mockImplementation(() => { throw new Error("HUD unavailable"); });
    try {
      const { onWake, onCommand } = listen("Hey Nex, open YouTube.");
      await run(onWake, { wav: WAV, speech: true });
      expect(onCommand).toHaveBeenCalledWith("open YouTube.", whenHeard);
    } finally {
      dispatch.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("polls for the clip when the detection's reply didn't carry it", async () => {
    // The usual case: the command is still being spoken when the detection is reported.
    let polls = 0;
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "plugin:phone|poll_wake_word"
        ? ++polls < 4
          ? { seq: 1, listening: true }
          : { seq: 1, listening: true, preRoll: WAV, speech: true }
        : undefined,
    );
    const { onWake, onCommand } = listen("Hey Nex set a timer for five minutes");
    await run(onWake, undefined);
    expect(polls).toBe(4);
    expect(onCommand).toHaveBeenCalledWith("set a timer for five minutes", whenHeard);
  });

  it("says why when it is busy, and never queues the command", async () => {
    // Native had beeped and buzzed, then nothing (2026-12-04).
    const onBusy = vi.fn(async () => false);
    const { onWake, onCommand, transcribe } = listen("Hey Nex, open YouTube.", { onBusy });
    await run(onWake, { wav: WAV, speech: true });
    expect(onBusy).toHaveBeenCalledTimes(1);
    expect(transcribe).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("goes ahead when being busy was only a reply being read out, now cut short", async () => {
    const onBusy = vi.fn(async () => true);
    const { onWake, onCommand } = listen("Hey Nex, stop the music.", { onBusy });
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).toHaveBeenCalledWith("stop the music.", whenHeard);
  });

  it("never stops the engine to take the microphone", async () => {
    const { onWake } = listen("Hey Nex, open YouTube.");
    await run(onWake, { wav: WAV, speech: true });
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|stop_wake_word");
  });
});

describe("polling", () => {
  it("does not restart the microphone or consume stale detections while TTS pauses wake word", async () => {
    const { l } = makeListener();
    (l as unknown as { lastSeq: number }).lastSeq = 5;
    const onWake = vi.spyOn(
      l as unknown as { onWake: (clip?: unknown) => Promise<void> },
      "onWake",
    );
    invokeMock.mockResolvedValue({
      seq: 6,
      listening: false,
      pausedForSpeech: true,
      preRoll: "stale",
    });

    await pollOf(l)();

    expect((l as unknown as { lastSeq: number }).lastSeq).toBe(6);
    expect(onWake).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|start_wake_word");
  });

  it("keeps one poll in flight, so the reply carrying the wake audio can't be overtaken", async () => {
    // Live 2026-09-27: two polls 114 ms apart; the second, tiny reply beat the ~130 KB one
    // that carried the audio, and the wake went through unchecked.
    const { l } = makeListener();
    let answer!: (v: unknown) => void;
    invokeMock.mockImplementation(() => new Promise((r) => (answer = r)));
    const first = pollOf(l)();
    await pollOf(l)(); // fires while the first is still waiting
    expect(invokeMock.mock.calls.filter(([command]) => command === "plugin:phone|poll_wake_word")).toHaveLength(1);

    const onWake = vi
      .spyOn(l as unknown as { onWake: (p?: string) => Promise<void> }, "onWake")
      .mockResolvedValue(undefined);
    (l as unknown as { lastSeq: number }).lastSeq = 4;
    answer({ seq: 5, listening: true, preRoll: "UklGRg==" });
    await first;
    expect(onWake).toHaveBeenCalledWith({ wav: "UklGRg==", speech: true, seq: 5 }, 5);
  });

  it("gives up on a poll the bridge never answered", async () => {
    vi.useFakeTimers();
    const { l } = makeListener();
    invokeMock.mockImplementation(() => new Promise(() => {})); // dropped reply
    void pollOf(l)();
    await vi.advanceTimersByTimeAsync(3_100);
    void pollOf(l)();
    expect(invokeMock.mock.calls.filter(([command]) => command === "plugin:phone|poll_wake_word")).toHaveLength(2);
  });
});

describe("Persian Nex acoustic transcript contract", () => {
  for (const phrase of ["نکس بیدار شو", "نکس بیدار شو", "سلام نکس", "نکس", "Nex", "Neks", "نیکس"]) {
    it(`accepts ${phrase} and preserves the following command`, () => {
      expect(heardWakePhrase(phrase)).toBe(true);
      expect(commandAfterWake(`${phrase}، چراغ قوه رو بزن`)).toBe("چراغ قوه رو بزن");
      expect(commandAfterWake(phrase)).toBe("");
    });
  }
  it("rejects substrings and keeps the last full address", () => {
    for (const text of ["next", "annex", "نکست", "فونکس"])
      expect(heardWakePhrase(text)).toBe(false);
    expect(commandAfterWake("سلام نکس نه، نکس بیدار شو، نور صفحه رو کم کن")).toBe(
      "نور صفحه رو کم کن",
    );
  });
});


describe("exclusive native PCM wake handoff", () => {
  it("waits for the AudioRecord PCM result, then hands that clip to the wake transcriber exactly once", async () => {
    const onStatus = vi.fn();
    const listener = new WakeWordListener({ isBusy: () => false, onStatus, onCommand: vi.fn() });
    (listener as unknown as { on: boolean }).on = true;
    invokeMock.mockResolvedValueOnce({ seq: 101, pending: true, pausedForSpeech: true, nativeHandoff: true, listening: false });
    await pollOf(listener)();
    expect(onStatus).not.toHaveBeenCalledWith("listening");
    invokeMock.mockImplementation(async (command: string, args?: { action?: string; seq?: number }) =>
      args?.action ? { ok: args.seq === 101, summary: "sequence-scoped test ACK" }
        : { seq: 101, pending: true, pausedForSpeech: true, nativeHandoff: true, preRoll: "UklGRnh4eHhXQVZFZm10IA==", speech: true, listening: false });
    await pollOf(listener)();
    expect(onStatus).toHaveBeenCalledWith("listening");
    expect((listener as unknown as { pendingHandledSeq: number }).pendingHandledSeq).toBe(101);
    // Sequenced auto-wake cleanup is native-owned: JS must ACK the terminal outcome, not restart capture.
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith("plugin:phone|poll_wake_word", expect.objectContaining({ action: "turn_complete", seq: 101 })));
    expect(startCalls()).toHaveLength(0);
  });
  it("does not restart a dormant recorder during model or speech playback", async () => {
    const { l } = makeListener();
    invokeMock.mockResolvedValue({ seq: 101, pending: false, pausedForSpeech: true, nativeHandoff: false, listening: false });
    for (let i = 0; i < 30; i++) await pollOf(l)();
    expect(startCalls()).toHaveLength(0);
  });
});


it("does not mark a cold wake handled until its PCM arrives", async () => {
  const onStatus = vi.fn();
  const listener = new WakeWordListener({ isBusy: () => false, onStatus, onCommand: vi.fn() });
  (listener as unknown as { on: boolean }).on = true;
  invokeMock.mockResolvedValue({ seq: 201, pending: true, pausedForSpeech: true, nativeHandoff: true });
  await pollOf(listener)(); await pollOf(listener)();
  expect((listener as unknown as { pendingHandledSeq: number }).pendingHandledSeq).toBe(-1);
  invokeMock.mockResolvedValue({ seq: 201, pending: true, pausedForSpeech: true, nativeHandoff: true, preRoll: "AA==", speech: true });
  await pollOf(listener)();
  expect((listener as unknown as { pendingHandledSeq: number }).pendingHandledSeq).toBe(201);
  expect(onStatus).toHaveBeenCalledWith("listening");
});



describe("direct wake-entry PCM signal (no polling wait, no touch)", () => {
  async function booted() {
    const onStatus = vi.fn();
    const onCommand = vi.fn();
    const l = new WakeWordListener({ isBusy: () => false, onStatus, onCommand });
    (l as unknown as { on: boolean }).on = true;
    (l as unknown as { boot: () => void }).boot();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    return { l, onStatus, onCommand };
  }
  const stop = (l: WakeWordListener) => {
    l.stop();
    invokeMock.mockResolvedValue({ seq: 0, listening: true });
  };

  it("subscribes and immediately polls until PCM is available", async () => {
    const { l, onStatus } = await booted();
    expect(listenerMock.add).toHaveBeenCalledWith("phone", "wake-entry", expect.any(Function));
    invokeMock.mockImplementation(async (command: string) => command === "plugin:phone|start_wake_word"
      ? { ok: true, summary: "listening" }
      : { seq: 77, pending: true, pausedForSpeech: true, nativeHandoff: true, preRoll: "AA==", speech: true, listening: false });
    listenerMock.handlers[0]!();
    await vi.waitFor(() => expect(onStatus).toHaveBeenCalledWith("listening"));
    expect((l as unknown as { pendingHandledSeq: number }).pendingHandledSeq).toBe(77);
    stop(l);
  });

  it("queues one poll when wake-entry arrives during an outstanding poll", async () => {
    const { l, onStatus } = await booted();
    let finishFirst!: (v: unknown) => void;
    let polls = 0;
    invokeMock.mockImplementation((command: string, args?: { action?: string; seq?: number }) => {
      if (command === "plugin:phone|start_wake_word") return Promise.resolve({ ok: true, summary: "listening" });
      if (command === "plugin:phone|wake_debug_trace") return Promise.resolve({ ok: true });
      if (command === "plugin:phone|poll_wake_word" && args?.action) return Promise.resolve({ ok: args.seq === 8, summary: "sequence-scoped test ACK" });
      polls += 1;
      if (polls === 1) return new Promise((resolve) => { finishFirst = resolve; });
      return Promise.resolve({ seq: 8, pending: true, pausedForSpeech: true, nativeHandoff: true, preRoll: "AA==", speech: true });
    });
    const poll = (l as unknown as { poll: () => Promise<void> }).poll;
    const first = poll.call(l);
    listenerMock.handlers[0]!();
    await Promise.resolve();
    expect((l as unknown as { wakeEntryQueued: boolean }).wakeEntryQueued).toBe(true);
    finishFirst({ seq: 7, pending: false, listening: true });
    await first;
    await vi.waitFor(() => expect(onStatus).toHaveBeenCalledWith("listening"));
    expect(polls).toBe(2);
    stop(l);
  });

  it("delivers PCM while the WebView is hidden, without native recognizer state", async () => {
    const { l, onStatus } = await booted();
    vi.stubGlobal("document", { visibilityState: "hidden" });
    try {
      invokeMock.mockResolvedValue({ seq: 101, pending: true, pausedForSpeech: true, nativeHandoff: true, preRoll: "AA==", speech: true, listening: false });
      await pollOf(l)();
      await vi.waitFor(() => expect(onStatus).toHaveBeenCalledWith("listening"));
      expect((l as unknown as { pendingHandledSeq: number }).pendingHandledSeq).toBe(101);
    } finally {
      vi.unstubAllGlobals();
      stop(l);
    }
  });

  it("does not subscribe after the listener is stopped", async () => {
    const l = new WakeWordListener({ isBusy: () => false, onCommand: vi.fn() });
    l.stop();
    (l as unknown as { attachWakeEntryListener: () => Promise<void> }).attachWakeEntryListener();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(listenerMock.add).not.toHaveBeenCalled();
  });
});
