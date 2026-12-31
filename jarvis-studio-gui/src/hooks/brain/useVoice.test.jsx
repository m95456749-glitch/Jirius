/* Voice requests (2026-12-04, "chained commands hardly work"): a command cut by a pause
 * on a joiner listens on for the rest, a wake heard while busy says why, and a wake's
 * command goes out as a spoken request. The mic, the recogniser and the wake engine are
 * stand-ins; the joiner rule itself is stt.ts's own. */
import { createElement, useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sttSelection = vi.hoisted(() => ({ provider: "groq", experimentalEnabled: true }));
const mic = { done: null, noSpeechMs: undefined, starts: 0 };
let wake = null; // the options useVoice hands the wake singleton
let barge;
let heard = ""; // what the recogniser writes for the next recording

vi.mock("../../brain/platform/cloudAudioConsent", () => ({
  requireCloudAudioReady: vi.fn(async () => "groq"),
  getCloudAudioProvider: vi.fn(async () => "groq"),
  CLOUD_AUDIO_SETTINGS_CHANGED: "arvo-cloud-audio-settings-changed",
}));
vi.mock("../../brain/platform/sttProviderSelector", () => ({
  loadSttSelection: vi.fn(async () => ({ ...sttSelection })),
  selectSttProvider: (selection, options = {}) => options.nativeWake ? "android" :
    selection.experimentalEnabled ? selection.provider : "android",
}));
vi.mock("../../brain/platform", () => ({
  ensureMicrophonePermission: vi.fn(async () => ({ ok: true })),
  closeAssist: vi.fn(async () => false),
  pollAssist: vi.fn(async () => ({ pressed: false, compact: false })),
}));
vi.mock("../../brain/platform/webspeech", () => ({
  webSpeechTTS: { stop: vi.fn(), speak: vi.fn(async () => {}) },
  speakNativeLocal: vi.fn(async () => {}),
  stopTtsForCapture: vi.fn(async () => true),
  prewarmEdgeSpeech: vi.fn(),
}));
vi.mock("../../brain/platform/bargeIn", () => ({
  BargeInCapture: class {
    triggered = false;
    async start(options) { barge = { options, capture: this }; }
    cancel() { this.cancelled = true; }
  },
}));
vi.mock("../../brain/platform/wakeword", () => ({
  emitWakeDiagnosticToast: vi.fn(),
  syncWakeWord: (opts) => {
    wake = opts;
  },
}));
vi.mock("../../brain/platform/voiceCaptureLease", () => ({
  setVoiceCaptureLease: vi.fn(async () => {}),
}));
vi.mock("./storage", () => ({ saveStored: vi.fn() }));
vi.mock("../../brain/platform/voskOffline", () => ({
  transcribeVoskOffline: vi.fn(async () => "سلام"),
  releaseVoskOffline: vi.fn(),
}));
vi.mock("../../brain/platform/stt", async (actual) => ({
  ...(await actual()),
  transcribe: vi.fn(async () => heard),
  MicRecorder: class {
    async start(options) {
      this.heardSpeech = false;
      mic.recorder = this;
      mic.onInterrupted = options?.onInterrupted;
      mic.preview = options?.onPreview;
      mic.starts += 1;
    }
    onSpeechEnd(done, noSpeechMs) {
      mic.done = done;
      mic.noSpeechMs = noSpeechMs;
    }
    async stop() {
      mic.stops = (mic.stops || 0) + 1;
      return new Blob(["audio"]);
    }
    cancel() { mic.cancelled = true; }
    async release() { mic.released = true; }
  },
}));

vi.mock("../../brain/platform/nativeSpeech", () => ({
  authorizeNativeSpeech: vi.fn(async () => {}),
  NativeAudioMicRecorder: class {
    async start(options) { mic.starts++; mic.nativeAudio = true; mic.recorder = this; mic.onInterrupted = options?.onInterrupted; options?.onReady?.(); }
    onSpeechEnd(done, noSpeechMs) { mic.done = done; mic.noSpeechMs = noSpeechMs; }
    async stop() { mic.stops = (mic.stops || 0) + 1; return Object.assign(new Blob(["audio/wav"]), { audioRecordCapture: true }); }
    async cancel() { mic.cancelled = true; }
    async release() { mic.released = true; }
  },

  transcribeNativeAudio: vi.fn(async () => heard),
  NativeMicRecorder: class {
    constructor(_language, partial) { mic.nativePartial = partial; }
    async start() { mic.starts++; mic.native = true; }
    onSpeechEnd(done) { mic.done = done; }
    async stop() { return Object.assign(new Blob(["native"]), { nativeTranscript: heard }); }
    cancel() { mic.cancelled = true; }
    async release() { mic.released = true; }
  },
}));

const { ensureMicrophonePermission } = await import("../../brain/platform");
const { requireCloudAudioReady } = await import("../../brain/platform/cloudAudioConsent");
const { transcribe } = await import("../../brain/platform/stt");
const { transcribeNativeAudio } = await import("../../brain/platform/nativeSpeech");
const { setVoiceCaptureLease } = await import("../../brain/platform/voiceCaptureLease");
const { emitWakeDiagnosticToast } = await import("../../brain/platform/wakeword");
const { transcribeVoskOffline, releaseVoskOffline } = await import("../../brain/platform/voskOffline");
const { webSpeechTTS, speakNativeLocal, stopTtsForCapture, prewarmEdgeSpeech } = await import("../../brain/platform/webspeech");
const { useVoice } = await import("./useVoice");

let voice;
let props;
let renderer;
let sent; // each request: its text, and the marks that make it `spoken`
function App(input) {
  const value = useVoice(input);
  useEffect(() => {
    voice = value;
  });
  return null;
}

beforeEach(async () => {
  Object.assign(sttSelection, { provider: "groq", experimentalEnabled: true });
  vi.mocked(setVoiceCaptureLease).mockReset().mockResolvedValue(undefined);
  vi.mocked(emitWakeDiagnosticToast).mockClear();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
  vi.stubGlobal("navigator", { userAgent: "Android", vibrate: vi.fn() });
  vi.stubGlobal("document", new EventTarget()); // never "visible": no assistant polling
  Object.assign(mic, { done: null, noSpeechMs: undefined, starts: 0, stops: 0, native: false, cancelled: false, recorder: null, onInterrupted: null });
  heard = "";
  barge = null;
  sent = [];
  const voiceMarksRef = { current: null };
  props = {
    stored: { groqKey: "gsk_test" },
    setStored: vi.fn(),
    secretsReady: true,
    setStatus: vi.fn(),
    busyRef: { current: false },
    brainRef: { current: {} },
    listeningRef: { current: false },
    listenStartingRef: { current: false },
    voiceMarksRef,
    turnAbortRef: { current: null },
    // useChatTurns reads (and clears) the marks as the request goes out.
    sendMessage: vi.fn(async (text) => {
      sent.push({ text, marks: voiceMarksRef.current });
    }),
    pushWarning: vi.fn(),
    warmUp: vi.fn(),
  };
  await act(async () => {
    renderer = create(createElement(App, props));
  });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(transcribe).mockClear();
  vi.mocked(prewarmEdgeSpeech).mockClear();
  vi.mocked(transcribeNativeAudio).mockClear();
  vi.mocked(transcribeVoskOffline).mockClear();
  vi.mocked(releaseVoskOffline).mockClear();
  vi.mocked(ensureMicrophonePermission).mockClear();
});

/** "Hey Jarvis, <text>" as the wake listener hands it over. */
async function wakeSays(text) {
  await act(async () => wake.onCommand(text, { heardAt: 1, transcribedAt: 2 }));
}
/** The open mic hears the speaker stop (or, `heard: false`, nothing said). */
async function speakerStops(end = { heard: true, silenceMs: 1400 }) {
  await act(async () => mic.done(end));
}

describe("a spoken chain cut by a pause", () => {
  it("listens on after a wake command that stops on a joiner, and sends both parts as one", async () => {
    await wakeSays("turn on the torch and...");
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.listeningRef.current).toBe(true);
    expect(mic.noSpeechMs).toBe(4000);

    heard = "set an alarm for 7.";
    await speakerStops({ heard: true, silenceMs: 2000 });
    expect(sent).toEqual([
      {
        text: "turn on the torch and set an alarm for 7.",
        marks: expect.objectContaining({ silenceMs: 2000 }),
      },
    ]);
  });

  it("sends the first part alone when nothing more is said, without asking the recogniser", async () => {
    await wakeSays("turn on the torch and...");
    await speakerStops({ heard: false, silenceMs: 4000 });
    expect(transcribe).not.toHaveBeenCalled();
    expect(sent.map((s) => s.text)).toEqual(["turn on the torch"]);
  });

  it("does the same for tap-to-talk when the pause ended it", async () => {
    await act(async () => voice.triggerListen());
    heard = "Turn on the torch, then";
    await speakerStops();
    expect(props.sendMessage).not.toHaveBeenCalled();
    heard = "set an alarm for 7";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["Turn on the torch, then set an alarm for 7"]);
  });

  it("takes a second tap as the user's own end", async () => {
    await act(async () => voice.triggerListen());
    heard = "Turn on the torch and";
    await act(async () => voice.triggerListen()); // the second tap: send now
    expect(mic.starts).toBe(1);
    expect(sent.map((s) => s.text)).toEqual(["Turn on the torch and"]);
  });
});

describe("Hey Jarvis", () => {
  it("shows the selected provider and confirms wake delivery to chat", async () => {
    heard = "Hey Nex, open YouTube.";
    await act(async () => wake.transcribe(new Blob(["wav"], { type: "audio/wav" }), { signal: new AbortController().signal }));
    expect(emitWakeDiagnosticToast).toHaveBeenCalledWith("[WAKE 2] STT started: groq");
    await wakeSays("open YouTube.");
    expect(emitWakeDiagnosticToast).toHaveBeenCalledWith("[WAKE 4] Command delivered to chat");
    expect(sent).toEqual([{ text: "open YouTube.", marks: { heardAt: 1, transcribedAt: 2 } }]);
  });

  /** A wake heard while busy: may it go ahead? */
  async function wakeWhileBusy() {
    vi.useFakeTimers();
    props.busyRef.current = true;
    let free;
    await act(async () => {
      const answer = wake.onBusy();
      await vi.advanceTimersByTimeAsync(300);
      free = await answer;
    });
    vi.useRealTimers();
    return free;
  }

  it("says why when a turn is still working, and drops the wake", async () => {
    expect(await wakeWhileBusy()).toBe(false);
    expect(props.pushWarning).toHaveBeenCalledWith(
      "Still working on your last request — STOP cancels it.",
    );
  });

  it("cuts a reply being read out short and goes ahead, as the assistant button does", async () => {
    // The turn ends once its spoken reply does.
    vi.mocked(webSpeechTTS.stop).mockImplementationOnce(() => {
      props.busyRef.current = false;
    });
    expect(await wakeWhileBusy()).toBe(true);
    expect(props.pushWarning).not.toHaveBeenCalled();
  });

  it("is ignored while the tap-to-talk mic is open: that is already recording it", async () => {
    props.listeningRef.current = true;
    let free;
    await act(async () => {
      free = await wake.onBusy();
    });
    expect(free).toBe(false);
    expect(props.pushWarning).not.toHaveBeenCalled();
  });
});


describe("explicit foreground voice conversation (mocked engines)", () => {
  it("does not open the microphone while Android permission is pending or denied", async () => {
    vi.stubEnv("VITE_VOSK_OFFLINE", "1");
    Object.assign(sttSelection, { provider: "vosk", experimentalEnabled: true });
    vi.mocked(ensureMicrophonePermission).mockResolvedValueOnce({ ok: false, summary: "Grant permission and retry." });
    await act(async () => voice.startContinuousVoice());
    expect(mic.starts).toBe(0);
    expect(voice.continuousVoice).toBe(false);
    expect(props.pushWarning).toHaveBeenCalledWith(expect.stringContaining("Grant permission"));
  });
  it("gates online recording on Android permission and handles denial", async () => {
    vi.mocked(ensureMicrophonePermission).mockResolvedValueOnce({ ok: false, summary: "Denied; check app settings." });
    await act(async () => voice.startContinuousVoice());
    expect(mic.starts).toBe(0);
    expect(props.pushWarning).toHaveBeenCalledWith(expect.stringContaining("check app settings"));
  });
  it("does not start after cancellation while the permission dialog is pending", async () => {
    let resolve;
    vi.mocked(ensureMicrophonePermission).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    let start;
    await act(async () => { start = voice.startContinuousVoice(); });
    expect(mic.starts).toBe(0);
    await act(async () => voice.stopContinuousVoice());
    await act(async () => { resolve({ ok: true }); await start; });
    expect(mic.starts).toBe(0);
    expect(props.sendMessage).not.toHaveBeenCalled();
  });
  it("opens online recording after permission is granted", async () => {
    await act(async () => voice.startContinuousVoice());
    expect(ensureMicrophonePermission).toHaveBeenCalled();
    expect(mic.starts).toBe(1);
  });
  it("discards an active recording when cloud consent changes", async () => {
    await act(async () => voice.startContinuousVoice());
    await act(async () => window.dispatchEvent(new Event("arvo-cloud-audio-settings-changed")));
    expect(mic.cancelled).toBe(true);
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
    expect(voice.continuousVoice).toBe(false);
  });
  it("stops without upload if the microphone track is interrupted", async () => {
    await act(async () => voice.startContinuousVoice());
    await act(async () => mic.onInterrupted());
    expect(mic.cancelled).toBe(true);
    expect(transcribe).not.toHaveBeenCalled();
    expect(props.pushWarning).toHaveBeenCalledWith(expect.stringContaining("Microphone access stopped"));
    expect(voice.continuousVoice).toBe(false);
  });
  it("discards tap-to-talk audio when the app is backgrounded", async () => {
    await act(async () => voice.triggerListen());
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(mic.cancelled).toBe(true);
    expect(transcribe).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
  });
  it("selects Native STT by default without setting the legacy cloud consent provider", async () => {
    Object.assign(sttSelection, { provider: "android", experimentalEnabled: false });
    vi.mocked(requireCloudAudioReady).mockClear();
    await act(async () => voice.startContinuousVoice());
    expect(mic.nativeAudio).toBe(true);
    expect(mic.starts).toBe(1);
    expect(vi.mocked(requireCloudAudioReady)).toHaveBeenCalledWith(props.stored);
  });
  it("does not fall back to Google Native STT after cloud transcription fails for AudioRecord PCM", async () => {
    Object.assign(sttSelection, { provider: "groq", experimentalEnabled: true });
    heard = "سلام";
    vi.mocked(transcribe).mockRejectedValueOnce(new Error("network unavailable"));
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(transcribeNativeAudio).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.pushWarning).toHaveBeenCalledWith("network unavailable");
  });
  it("uses local Vosk for successive trial turns without a cloud STT key", async () => {
    vi.stubEnv("VITE_VOSK_OFFLINE", "1");
    Object.assign(sttSelection, { provider: "vosk", experimentalEnabled: true });
    props.stored = { geminiKey: "chat-key", language: "fa" };
    await act(async () => renderer.update(createElement(App, props)));
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    await speakerStops();
    expect(transcribeVoskOffline).toHaveBeenCalledTimes(2);
    expect(transcribe).not.toHaveBeenCalled();
    expect(sent.map((s) => s.text)).toEqual(["سلام", "سلام"]);
    expect(mic.starts).toBe(3);
  });
  it("aborts an in-flight local transcription and drops a late result", async () => {
    vi.stubEnv("VITE_VOSK_OFFLINE", "1");
    Object.assign(sttSelection, { provider: "vosk", experimentalEnabled: true });
    let captured;
    let complete;
    vi.mocked(transcribeVoskOffline).mockImplementationOnce((_blob, signal) => {
      captured = signal;
      return new Promise((resolve) => { complete = resolve; });
    });
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    await act(async () => voice.stopContinuousVoice());
    expect(captured.aborted).toBe(true);
    expect(releaseVoskOffline).toHaveBeenCalledTimes(1);
    await act(async () => complete("نباید ارسال شود"));
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
  });
  it("never falls back to cloud STT when the trial model fails", async () => {
    vi.stubEnv("VITE_VOSK_OFFLINE", "1");
    Object.assign(sttSelection, { provider: "vosk", experimentalEnabled: true });
    vi.mocked(transcribeVoskOffline).mockRejectedValueOnce(new Error("model unavailable"));
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(transcribe).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(voice.continuousVoice).toBe(false);
    expect(props.pushWarning).toHaveBeenCalled();
  });
  it("runs 20 turns and waits for the reply before reopening the mic", async () => {
    await act(async () => voice.startContinuousVoice());
    expect(voice.continuousVoice).toBe(true);
    for (let i = 0; i < 20; i++) {
      let complete;
      props.sendMessage.mockImplementationOnce(async (text) => {
        sent.push({ text });
        await new Promise((resolve) => { complete = resolve; });
      });
      heard = i === 0 ? "سلام" : `درخواست شماره ${i}`;
      await speakerStops();
      expect(mic.starts).toBe(i + 1);
      expect(props.listeningRef.current).toBe(false);
      await act(async () => complete());
      expect(mic.starts).toBe(i + 2);
    }
    expect(sent).toHaveLength(20);
    expect(sent[0].text).toBe("سلام");
    await act(async () => voice.stopContinuousVoice());
    expect(props.listeningRef.current).toBe(false);
    expect(voice.continuousVoice).toBe(false);
  });
  it("ignores a duplicate endpoint callback while transcription is in flight", async () => {
    let resolveTranscription;
    vi.mocked(transcribe).mockImplementationOnce(() => new Promise((resolve) => { resolveTranscription = resolve; }));
    await act(async () => voice.startContinuousVoice());
    const callback = mic.done;
    await act(async () => {
      callback({ heard: true, silenceMs: 1400 });
      callback({ heard: true, silenceMs: 1400 });
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
    await act(async () => resolveTranscription("سلام"));
    expect(props.sendMessage).toHaveBeenCalledTimes(1);
    expect(sent.map((item) => item.text)).toEqual(["سلام"]);
  });
  it("uses AudioRecord VAD endpoint without the Google recognizer debounce", async () => {
    vi.useFakeTimers();
    heard = "سلام";
    await act(async () => voice.startContinuousVoice());
    await act(async () => mic.done({ heard: true, silenceMs: 900 }));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(props.sendMessage).toHaveBeenCalledTimes(1);
    expect(sent[0].text).toBe("سلام");
  });
  it("waits for playback stop acknowledgement before opening the mic", async () => {
    let release;
    vi.mocked(stopTtsForCapture).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    let start;
    await act(async () => { start = voice.startContinuousVoice(); });
    expect(mic.starts).toBe(0);
    await act(async () => { release(true); await start; });
    expect(mic.starts).toBe(1);
  });
  it("opens the Edge audio socket as soon as the user stops speaking, before transcription", async () => {
    props.stored = { groqKey: "gsk_test", tts: "edge", language: "fa", ttsVoice: "fa-IR-DilaraNeural" };
    await act(async () => renderer.update(createElement(App, props)));
    let release;
    vi.mocked(transcribe).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    heard = "سلام";
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(prewarmEdgeSpeech).toHaveBeenCalledWith({
      engine: "edge", language: "fa", voice: "fa-IR-DilaraNeural",
    });
    await act(async () => { release("سلام"); });
  });
  it("stops continuous voice without reopening the mic after an Edge TTS failure", async () => {
    const error = new Error("Edge TTS closed before the synthesis turn ended.");
    error.edgeTtsFailure = true;
    props.sendMessage.mockRejectedValueOnce(error);
    heard = "سلام";
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(voice.continuousVoice).toBe(false);
    expect(mic.starts).toBe(1);
    expect(props.pushWarning).toHaveBeenCalledWith(
      "Speech stopped before the reply finished. Please retry the request.",
    );
    expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(false);
  });
  it("does not restart when a non-speech brain turn rejects", async () => {
    props.sendMessage.mockRejectedValueOnce(new Error("turn failed"));
    heard = "سلام";
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(voice.continuousVoice).toBe(false);
    expect(mic.starts).toBe(1);
    expect(props.pushWarning).toHaveBeenCalled();
  });
  it("refuses to open the mic if audio playback cannot be stopped", async () => {
    vi.mocked(stopTtsForCapture).mockResolvedValueOnce(false);
    await act(async () => voice.startContinuousVoice());
    expect(mic.starts).toBe(0);
    expect(voice.continuousVoice).toBe(false);
    expect(props.pushWarning).toHaveBeenCalled();
  });
  it("stops on the first idle timeout without uploading silence", async () => {
    await act(async () => voice.startContinuousVoice());
    expect(mic.noSpeechMs).toBe(6000);
    await speakerStops({ heard: false, silenceMs: 6000 });
    expect(mic.starts).toBe(1);
    expect(voice.continuousVoice).toBe(false);
    expect(transcribe).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(false);
  });
  it.each(["فعلاً خداحافظ", "خسته نباشی"])("ends the call for %s", async (phrase) => {
    heard = phrase;
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(voice.continuousVoice).toBe(false);
    expect(props.sendMessage).toHaveBeenCalledWith("خدانگهدار");
    expect(mic.starts).toBe(1);
  });
  it.each(["خاموش شو", "برو بخواب", "فعلاً کافیه", "تمومه", "خدافظ", "میکروفن رو خاموش کن", "میکروفون رو خاموش کن", "فعلاً بای", "بای بای", "خداحافظ"])("takes the local no-AI fast exit for %s", async (phrase) => {
    heard = phrase;
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(speakNativeLocal).toHaveBeenCalledWith("فعلاً، مراقب خودت باش", "fa");
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(voice.continuousVoice).toBe(false);
    expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(false);
  });
  it("does not make network preview requests; only the final transcript reaches the model", async () => {
    await act(async () => voice.startContinuousVoice());
    expect(mic.preview).toBeUndefined();
    expect(transcribe).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
    heard = "درخواست نهایی";
    await speakerStops();
    expect(props.sendMessage).toHaveBeenCalledWith("درخواست نهایی");
  });
  it("drops a late transcription when stopped", async () => {
    let resolveTranscription;
    vi.mocked(transcribe).mockImplementationOnce(() => new Promise((r) => { resolveTranscription = r; }));
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    await act(async () => voice.stopContinuousVoice());
    await act(async () => resolveTranscription("نباید ارسال شود"));
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(mic.starts).toBe(1);
  });
  it("aborts the active voice turn when the session ends", async () => {
    let ctrl;
    props.sendMessage.mockImplementationOnce(async () => {
      ctrl = new AbortController();
      props.turnAbortRef.current = ctrl;
      await new Promise((resolve) => ctrl.signal.addEventListener("abort", resolve, { once: true }));
    });
    heard = "سلام";
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(ctrl.signal.aborted).toBe(false);
    await act(async () => voice.stopContinuousVoice());
    expect(ctrl.signal.aborted).toBe(true);
    expect(mic.starts).toBe(1);
  });

  it("aborts an in-flight STT request when the session ends", async () => {
    let captured;
    vi.mocked(transcribe).mockImplementationOnce((_blob, opts) => {
      captured = opts.signal;
      return new Promise((resolve) => captured.addEventListener("abort", () => resolve("ignored"), { once: true }));
    });
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    await act(async () => voice.stopContinuousVoice());
    expect(captured.aborted).toBe(true);
    expect(props.sendMessage).not.toHaveBeenCalled();
  });
  it("stops rather than continuously retrying a transcription error", async () => {
    vi.mocked(transcribe).mockRejectedValueOnce(new Error("offline"));
    await act(async () => voice.startContinuousVoice());
    await speakerStops();
    expect(voice.continuousVoice).toBe(false);
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(mic.starts).toBe(1);
  });
  it("stops on backgrounding and does not resume automatically", async () => {
    await act(async () => voice.startContinuousVoice());
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(voice.continuousVoice).toBe(false);
    expect(props.listeningRef.current).toBe(false);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(mic.starts).toBe(1);
  });
});

describe("secure credential startup diagnostics", () => {
  it("does not treat pending secure hydration as a deleted key or stop native wake", async () => {
    const previousWake = wake;
    props.secretsReady = false;
    props.stored = {};
    await act(async () => renderer.update(createElement(App, props)));
    expect(wake).toBe(previousWake);
    props.pushWarning.mockClear();
    await act(async () => voice.startListen({ autoSend: true }));
    expect(mic.starts).toBe(0);
    expect(props.pushWarning).toHaveBeenCalledWith(expect.stringContaining("بارگذاری"));
    props.secretsReady = true;
    props.stored = { groqKey: "gsk_test" };
    await act(async () => renderer.update(createElement(App, props)));
    await act(async () => voice.startListen({ autoSend: true }));
    expect(mic.starts).toBe(1);
  });
  it("visibly warns when secure hydration finishes without any STT credential", async () => {
    props.stored = {};
    props.pushWarning.mockClear();
    await act(async () => renderer.update(createElement(App, props)));
    expect(props.pushWarning).toHaveBeenCalledWith(expect.stringContaining("کلید Groq"));
    expect(mic.starts).toBe(0);
  });
});


describe("visible wake continuation", () => {
  it("reopens the follow-up mic after a completed foreground wake-originated reply", async () => {
    document.visibilityState = "visible";
    await wakeSays("سلام");
    expect(props.sendMessage).toHaveBeenCalledWith("سلام");
    expect(voice.continuousVoice).toBe(true);
    expect(mic.starts).toBe(1);
    expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(true);
  });
  it("does not start a live microphone from a hidden wake delivery", async () => {
    document.visibilityState = "hidden";
    await wakeSays("سلام");
    expect(mic.starts).toBe(0);
    expect(voice.continuousVoice).toBe(false);
  });
  it("observes native wake STT on a hidden WebView without starting a JS microphone", async () => {
    document.visibilityState = "hidden";
    await act(async () => wake.onNativeWake({ seq: 8, ok: true, done: false, partial: "سلام", listening: true }));
    expect(mic.starts).toBe(0);
    expect(voice.continuousVoice).toBe(false);
    expect(voice.liveTranscript).toBe("سلام");
    document.visibilityState = "visible";
  });
  it("still refuses an ordinary foreground start while the WebView is hidden", async () => {
    document.visibilityState = "hidden";
    await act(async () => { expect(await voice.startContinuousVoice()).toBe(false); });
    expect(mic.starts).toBe(0);
    document.visibilityState = "visible";
  });
  it("acknowledges the standalone Persian farewell فعلاً", async () => {
    await act(async () => voice.startContinuousVoice());
    heard = "فعلاً";
    await speakerStops();
    expect(props.sendMessage).toHaveBeenCalledWith("خدانگهدار");
    expect(voice.continuousVoice).toBe(false);
  });
});


describe("local barge-in handoff", () => {
  it("waits for native STOP and the captured command before opening the next main mic", async () => {
    document.visibilityState = "visible";
    await act(async () => voice.startContinuousVoice());
    let finishReply;
    props.sendMessage.mockImplementationOnce(() => new Promise(r => { finishReply = r; }));
    heard = "سلام";
    let turn;
    await act(async () => { turn = mic.done({ heard: true, silenceMs: 1000 }); });
    props.status = "speaking";
    await act(async () => renderer.update(createElement(App, { ...props })));
    expect(barge).not.toBeNull();
    barge.capture.triggered = true;
    await act(async () => barge.options.onStart());
    expect(stopTtsForCapture).toHaveBeenCalled();
    await act(async () => { finishReply(); });
    expect(mic.starts).toBe(1);
    heard = "ساعت چند است";
    await act(async () => { await barge.options.onComplete(new Blob(["user PCM"])); await turn; });
    expect(props.sendMessage).toHaveBeenLastCalledWith("ساعت چند است");
    expect(mic.starts).toBe(2);
  });
  it("STOP discards an interrupted capture and never uploads its pending blob", async () => {
    document.visibilityState = "visible";
    await act(async () => voice.startContinuousVoice());
    props.status = "speaking";
    await act(async () => renderer.update(createElement(App, { ...props })));
    barge.capture.triggered = true;
    await act(async () => barge.options.onStart());
    await act(async () => voice.stopContinuousVoice());
    await act(async () => barge.options.onComplete(new Blob(["discarded"])));
    expect(transcribe).not.toHaveBeenCalled();
    expect(voice.continuousVoice).toBe(false);
  });
});


it("unlocks capture after a Groq 403 without replacing the Persian banner or sending an empty turn", async () => {
  await act(async () => voice.startContinuousVoice());
  const message = "ارور ۴۰۳: لطفاً اتصال فیلترشکن به سرور Groq را بررسی کنید";
  vi.mocked(transcribe).mockRejectedValueOnce(new Error(message));
  await speakerStops();
  expect(props.pushWarning).toHaveBeenLastCalledWith(message);
  expect(props.setStatus).toHaveBeenLastCalledWith("idle");
  expect(voice.continuousVoice).toBe(false);
  expect(props.sendMessage).not.toHaveBeenCalled();
  await act(async () => voice.startContinuousVoice());
  expect(mic.starts).toBe(2);
});

it("fails closed without a selected cloud/offline provider and never invokes system recognition", async () => {
  const { requireCloudAudioReady } = await import("../../brain/platform/cloudAudioConsent");
  vi.mocked(requireCloudAudioReady).mockResolvedValue("android");
  Object.assign(sttSelection, { provider: "android", experimentalEnabled: false });
  props.stored = { language: "fa" };
  await act(async () => renderer.update(createElement(App, props)));
  await act(async () => voice.startListen({ autoSend: true }));
  expect(mic.starts).toBe(0);
  expect(transcribe).not.toHaveBeenCalled();
  expect(transcribeNativeAudio).not.toHaveBeenCalled();
  expect(props.sendMessage).not.toHaveBeenCalled();
  expect(props.pushWarning).toHaveBeenCalledWith(expect.stringContaining("SpeechRecognizer سیستمی"));
  vi.mocked(requireCloudAudioReady).mockResolvedValue("groq");
});

it("observes direct native wake partials and forwards the final transcript without JS recording", async () => {
  await act(async () => wake.onNativeWake({ seq: 10, ok: true, done: false, text: "", partial: "سلام رفیق", error: "", listening: true }));
  expect(mic.starts).toBe(0);
  expect(voice.liveTranscript).toBe("سلام رفیق");
  await act(async () => wake.onNativeWake({ seq: 10, ok: true, done: true, text: "سلام رفیق", partial: "سلام رفیق", error: "", listening: false }));
  expect(mic.starts).toBe(0);
  expect(props.sendMessage).toHaveBeenCalledWith("سلام رفیق");
  expect(transcribe).not.toHaveBeenCalled();
});

it("delivers a command the service-owned recognizer already finished (zero-touch, no second mic)", async () => {
  await act(async () => wake.onNativeWake({
    seq: 9, ok: true, done: true, text: "چراغ را روشن کن", partial: "چراغ را روشن کن", error: "", listening: false,
  }));
  expect(mic.starts).toBe(0);
  expect(props.sendMessage).toHaveBeenCalledWith("چراغ را روشن کن");
  expect(transcribe).not.toHaveBeenCalled();
  await act(async () => voice.stopContinuousVoice());
});

it("keeps the Kotlin-owned recognizer in flight and sends its final result once", async () => {
  await act(async () => wake.onNativeWake({
    seq: 10, ok: true, done: false, text: "", partial: "چراغ", error: "", listening: true,
  }));
  expect(mic.starts).toBe(0);
  expect(mic.native).toBe(false);
  await act(async () => wake.onNativeWake({
    seq: 10, ok: true, done: true, text: "چراغ را روشن کن", partial: "چراغ", error: "", listening: false,
  }));
  expect(mic.starts).toBe(0);
  expect(props.sendMessage).toHaveBeenCalledWith("چراغ را روشن کن");
  expect(transcribe).not.toHaveBeenCalled();
});

it("forwards native wake final text without requiring a selected JS STT recorder", async () => {
  await act(async () => wake.onNativeWake({
    seq: 11, ok: true, done: true, text: "سلام رفیق", partial: "سلام رفیق", error: "", listening: false,
  }));
  expect(mic.starts).toBe(0);
  expect(transcribe).not.toHaveBeenCalled();
  expect(props.sendMessage).toHaveBeenCalledWith("سلام رفیق");
});

it("clears stale JS listening flags and forwards a completed native result", async () => {
  props.listeningRef.current = true;
  props.listenStartingRef.current = true;
  await act(async () => wake.onNativeWake({
    seq: 13, ok: true, done: true, text: "حالت چطوره", partial: "حالت چطوره", error: "", listening: false,
  }));
  expect(props.listeningRef.current).toBe(false);
  expect(props.listenStartingRef.current).toBe(false);
  expect(props.sendMessage).toHaveBeenCalledWith("حالت چطوره");
  expect(transcribe).not.toHaveBeenCalled();
});

it("dispatches a native transcript and reopens follow-up capture after the reply", async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  let resolveLease;
  vi.mocked(setVoiceCaptureLease).mockImplementationOnce(() => new Promise((resolve) => { resolveLease = resolve; }));
  let delivery;
  await act(async () => {
    delivery = wake.onNativeWake({
      seq: 12, ok: true, done: true, text: "سلام نکس", partial: "سلام نکس", error: "", listening: false,
    });
    await Promise.resolve();
  });
  expect(props.sendMessage).toHaveBeenCalledWith("سلام نکس");
  expect(mic.starts).toBe(0);
  await act(async () => {
    resolveLease();
    await delivery;
  });
  expect(mic.starts).toBe(1);
  expect(voice.continuousVoice).toBe(true);
  expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(true);
});

it("disarms a silent follow-up after five seconds and releases mic ownership", async () => {
  vi.useFakeTimers();
  await act(async () => { await voice.startContinuousVoice(); });
  heard = "hello";
  await speakerStops({ heard: true, silenceMs: 4500 });
  expect(mic.starts).toBe(2); // first turn, then exactly one follow-up recorder
  expect(voice.continuousVoice).toBe(true);

  await act(async () => { await vi.advanceTimersByTimeAsync(5200); });
  expect(mic.cancelled).toBe(true);
  expect(voice.continuousVoice).toBe(false);
  expect(props.listeningRef.current).toBe(false);
  expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(false);
});

it("does not disarm when speech reaches the five-second boundary", async () => {
  vi.useFakeTimers();
  await act(async () => { await voice.startContinuousVoice(); });
  heard = "hello";
  await speakerStops({ heard: true, silenceMs: 4500 });
  expect(mic.recorder).toBeTruthy();

  mic.recorder.heardSpeech = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(5200); });
  expect(voice.continuousVoice).toBe(true);
  expect(props.listeningRef.current).toBe(true);
  expect(setVoiceCaptureLease).toHaveBeenLastCalledWith(true);
  await act(async () => { voice.stopContinuousVoice(); await Promise.resolve(); });
});

describe("Persian transcript normalization is the same on every voice path (NEX-M5-01 P0-2)", () => {
  it("sends the Persian letters ی/ک on a one-shot tap-to-talk turn, not the Arabic ي/ك the recogniser wrote", async () => {
    // The recogniser may write Arabic yeh/kaf. Continuous mode already maps them to
    // Persian before the bubble and the model see them; a manual tap must match it.
    await act(async () => voice.triggerListen());
    heard = "تنظيمات را باز كن";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["تنظیمات را باز کن"]);
  });

  it("leaves English transcripts untouched on the manual path", async () => {
    props.stored = { groqKey: "gsk_test", language: "en" };
    await act(async () => voice.triggerListen());
    heard = "Open the settings";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["Open the settings"]);
  });
});
