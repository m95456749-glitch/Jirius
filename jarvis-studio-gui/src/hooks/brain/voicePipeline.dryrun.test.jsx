/* Boundary simulation, not an Android/acoustic or live-provider E2E test.
 * Real useVoice -> multipart Whisper client -> useChatTurns -> brain.ask -> TTS
 * completion -> next microphone turn. Hardware, HTTP responses, and brain are fakes. */
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ starts: 0, endpoint: null, wake: null, calls: [], speak: vi.fn(), beginStream: vi.fn(async () => null) }));
vi.mock("../../brain/platform", () => ({ ensureMicrophonePermission: async () => ({ ok: true }), closeAssist: async () => false, pollAssist: async () => ({ pressed: false }) }));
vi.mock("../../brain/platform/webspeech", () => ({ stopTtsForCapture: async () => true, prewarmEdgeSpeech: vi.fn(), webSpeechTTS: { speak: io.speak, beginStream: io.beginStream, stop: vi.fn() } }));
vi.mock("../../brain/platform/sttProviderSelector", () => ({
  loadSttSelection: async () => ({ provider: "groq", experimentalEnabled: true }),
  selectSttProvider: (selection, options = {}) => options.nativeWake ? "android" : selection.provider,
}));
vi.mock("../../brain/platform/cloudAudioConsent", () => ({
  CLOUD_AUDIO_SETTINGS_CHANGED: "consent-changed", requireCloudAudioReady: async () => "groq", getCloudAudioProvider: async () => "groq", requireCloudAudioConsent: async () => {},
  withCloudAudioRequest: (signal, work) => work(signal || new AbortController().signal),
  withCloudAudioAuthorization: (_provider, signal, work) => work(signal || new AbortController().signal),
}));
vi.mock("../../brain/tools/httpClient", () => ({ inTauri: () => false, singleAttemptFetch: async (url, init) => {
  const body = new FormData();
  for (const [key, value] of init.body.entries()) body.append(key, value);
  io.calls.push({ url, init: { ...init, body } });
  return new Response(JSON.stringify({ text: "  سلام نکس، یک پاسخ کوتاه بده  " }), { status: 200 });
}, platformFetch: () => { throw new Error("Unexpected retry transport"); }, withRetry: async work => work() }));
vi.mock("../../brain/platform/stt", async original => ({ ...(await original()), MicRecorder: class {
  async start() { io.starts++; }
  onSpeechEnd(done) { io.endpoint = done; }
  async stop() { return new Blob([new Uint8Array(44)], { type: "audio/wav" }); }
  cancel() {}
} }));
vi.mock("../../brain/platform/wakeword", () => ({ emitWakeDiagnosticToast: vi.fn(), syncWakeWord: opts => { io.wake = opts; } }));
vi.mock("./storage", () => ({ saveStored: vi.fn() }));
vi.mock("../../brain/workflow", () => ({ WorkflowJournal: class { list() { return []; } } }));
vi.mock("../../brain/turnTiming", () => ({ timingLine: () => "simulated" }));
vi.mock("../useChatActivity", () => ({ publicChatError: () => "simulated error" }));
import { useVoice } from "./useVoice";
import { useChatTurns } from "./useChatTurns";
const ref = current => ({ current });
let tree;
afterEach(async () => { await act(async () => tree?.unmount()); vi.unstubAllGlobals(); });
it("submits final Persian exactly once and never reopens the microphone before real playback completion", async () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  io.starts = 0; io.calls = [];
  const played = [];
  io.speak.mockImplementation(() => new Promise(resolve => played.push(resolve)));
  const displayed = [];
  const longPersianReply = [
    "پاراگراف اول: چرخهٔ گفتار باید کامل بماند و جمله‌های فارسی را درست پخش کند.",
    "پاراگراف دوم: یک مکث طبیعی نباید باعث ارسال زودهنگام متن ناقص شود.",
    "پاراگراف سوم: قطعات صوتی تا پایان تولید و پخش در صف باقی می‌مانند.",
    "پاراگراف چهارم: هنگام تأخیر شبکه میکروفون نباید زودتر از موعد فعال شود.",
    "پاراگراف پنجم: پس از پایان واقعی پاسخ، میکروفون برای نوبت بعدی بازمی‌گردد.",
  ].join("\n\n");
  let releaseAnswer;
  const delayedAnswer = new Promise(resolve => { releaseAnswer = resolve; });
  const ask = vi.fn(async text => {
    expect(text).toBe("سلام نکس، یک پاسخ کوتاه بده");
    await delayedAnswer;
    return longPersianReply;
  });
  const shared = {
    brainRef: ref({ ask }), busyRef: ref(false), listeningRef: ref(false), listenStartingRef: ref(false), voiceMarksRef: ref(null),
    turnAbortRef: ref(null), storedRef: ref({ groqKey: "synthetic-key", tts: "edge", language: "fa" }),
    userInteractedRef: ref(false), mutedRef: ref(false), phoneTaskStopRef: ref(false), pcRef: ref(null), pcCommandRef: ref(null),
    setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(),
    beginChat: async text => { displayed.push(text); return { request: {}, finish: async answer => { displayed.push(answer); } }; },
  };
  let voice;
  function Harness() {
    const chat = useChatTurns(shared);
    voice = useVoice({ ...shared, stored: shared.storedRef.current, secretsReady: true, setStored: vi.fn(), sendMessage: chat.sendMessage });
    return null;
  }
  await act(async () => { tree = create(createElement(Harness)); });
  await act(async () => voice.startContinuousVoice());
  expect(io.starts).toBe(1);
  await act(async () => { io.endpoint({ heard: true, silenceMs: 700 }); await new Promise(resolve => setImmediate(resolve)); });
  expect(io.calls).toHaveLength(1);
  expect(io.calls[0].url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
  const form = io.calls[0].init.body;
  expect(form.get("model")).toBe("whisper-large-v3");
  expect(form.get("language")).toBe("fa");
  expect(form.get("response_format")).toBe("json");
  expect(form.get("file").type).toBe("audio/wav");
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0][4]).toMatchObject({ spoken: true });
  expect(displayed).toEqual(["سلام نکس، یک پاسخ کوتاه بده"]);
  expect(io.speak).not.toHaveBeenCalled(); // delayed model response has not completed
  expect(io.starts).toBe(1);
  expect(shared.listeningRef.current).toBe(false);
  await act(async () => { releaseAnswer(); await new Promise(resolve => setImmediate(resolve)); });
  expect(displayed).toEqual(["سلام نکس، یک پاسخ کوتاه بده", longPersianReply]);
  expect(io.speak).toHaveBeenCalledWith(longPersianReply, expect.anything());
  expect(io.starts).toBe(1); // five-paragraph playback is still pending
  await act(async () => { played.shift()(); await new Promise(resolve => setImmediate(resolve)); });
  expect(io.starts).toBe(2);
  expect(shared.listeningRef.current).toBe(true);
  await act(async () => { io.endpoint({ heard: false, silenceMs: 5000 }); });
  expect(voice.continuousVoice).toBe(false);
  expect(io.calls).toHaveLength(1); // silence was not uploaded
});
