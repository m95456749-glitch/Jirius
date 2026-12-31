import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { useChatTurns } from "./useChatTurns";
import { beginLatencyTrace, finishLatencyTrace, resetLatencyTraceForTests } from "../../brain/platform/latencyTrace";
const tts = vi.hoisted(() => ({ beginStream: vi.fn(), speak: vi.fn() }));
vi.mock("../../brain/platform/webspeech", () => ({ webSpeechTTS: tts, prewarmEdgeSpeech: vi.fn() }));
vi.mock("../../brain/workflow", () => ({ WorkflowJournal: class { list() { return []; } } }));
vi.mock("../../brain/turnTiming", () => ({ timingLine: () => "timing" }));
vi.mock("../useChatActivity", () => ({ publicChatError: () => "Error" }));

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
it("prepares Edge alongside generation, but waits for approval and visible chat before audio", async () => {
  const generated = deferred();
  const displayed = deferred();
  const stream = { finish: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  tts.beginStream.mockResolvedValue(stream);
  tts.speak.mockReset();
  let request;
  let api;
  const ref = current => ({ current });
  const props = {
    brainRef: ref({ ask: vi.fn((...args) => { request = args[4]; return generated.promise; }) }),
    busyRef: ref(false), userInteractedRef: ref(false), mutedRef: ref(false), voiceMarksRef: ref(null),
    phoneTaskStopRef: ref(false), turnAbortRef: ref(null), storedRef: ref({ tts: "edge", language: "fa" }),
    pcRef: ref(null), pcCommandRef: ref(null), setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(),
    beginChat: async () => ({ request: {}, finish: () => displayed.promise }),
  };
  function Harness() { api = useChatTurns(props); return null; }
  let tree;
  await act(async () => { tree = create(createElement(Harness)); });
  let work;
  await act(async () => { work = api.sendMessage("سلام"); await Promise.resolve(); });
  expect(tts.beginStream).toHaveBeenCalled();
  expect(props.brainRef.current.ask).toHaveBeenCalled();
  expect(stream.finish).not.toHaveBeenCalled();
  await act(async () => { request.onReplyApproved("پاسخ"); generated.resolve("پاسخ"); await Promise.resolve(); });
  expect(stream.finish).not.toHaveBeenCalled();
  await act(async () => { displayed.resolve(); await work; });
  expect(stream.finish).toHaveBeenCalledWith("پاسخ");
  expect(tts.speak).not.toHaveBeenCalled();
  await act(async () => { tree.unmount(); });
});

it("streams tool-free voice deltas before completion and finishes the answer without replaying", async () => {
  const generated = deferred();
  const playback = deferred();
  const stream = { push: vi.fn(), finish: vi.fn(() => playback.promise), cancel: vi.fn(async () => {}) };
  tts.beginStream.mockResolvedValue(stream);
  tts.speak.mockReset();
  let request, api;
  const ref = current => ({ current });
  const showReply = vi.fn();
  const props = {
    brainRef: ref({ ask: vi.fn((...args) => { request = args[4]; return generated.promise; }) }),
    busyRef: ref(false), userInteractedRef: ref(false), mutedRef: ref(false), voiceMarksRef: ref({ heardAt: 1 }),
    phoneTaskStopRef: ref(false), turnAbortRef: ref(null), storedRef: ref({ tts: "edge", language: "fa", ttsVoice: "fa-IR-DilaraNeural" }),
    pcRef: ref(null), pcCommandRef: ref(null), setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(),
    beginChat: async () => ({ request: {}, showReply, finish: async () => {} }),
  };
  function Harness() { api = useChatTurns(props); return null; }
  let tree, work;
  await act(async () => { tree = create(createElement(Harness)); });
  await act(async () => { work = api.sendMessage("سلام"); });
  await act(async () => request.onReplyDelta("متن تأییدنشده."));
  expect(stream.push).toHaveBeenCalledWith("متن تأییدنشده.");
  expect(stream.finish).not.toHaveBeenCalled();
  await act(async () => request.onReplyApproved("پاسخ معتبر. جملهٔ دوم."));
  expect(showReply).toHaveBeenCalledWith("پاسخ معتبر. جملهٔ دوم.");
  expect(stream.finish).toHaveBeenCalledWith("پاسخ معتبر. جملهٔ دوم.");
  expect(props.busyRef.current).toBe(true);
  await act(async () => { generated.resolve("پاسخ معتبر. جملهٔ دوم."); });
  expect(props.busyRef.current).toBe(true); // still awaiting real playback
  await act(async () => { playback.resolve(); await work; });
  expect(stream.finish).toHaveBeenCalledTimes(1);
  expect(tts.speak).not.toHaveBeenCalled();
  expect(props.busyRef.current).toBe(false);
  await act(async () => tree.unmount());
});

it("releases busy/playback state if beginning the chat fails", async () => {
  let api;
  const ref = current => ({ current });
  const props = {
    brainRef: ref({ ask: vi.fn() }), busyRef: ref(false), userInteractedRef: ref(false),
    mutedRef: ref(false), voiceMarksRef: ref({ heardAt: 1 }), phoneTaskStopRef: ref(false),
    turnAbortRef: ref(null), storedRef: ref({ tts: "edge" }), pcRef: ref(null), pcCommandRef: ref(null),
    setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(),
    beginChat: async () => { throw new Error("storage failed"); },
  };
  function Harness() { api = useChatTurns(props); return null; }
  let tree;
  await act(async () => { tree = create(createElement(Harness)); });
  await act(async () => { await expect(api.sendMessage("سلام")).rejects.toThrow("storage failed"); });
  expect(props.busyRef.current).toBe(false);
  expect(props.turnAbortRef.current).toBeNull();
  expect(props.setStatus).toHaveBeenLastCalledWith("idle");
  expect(props.brainRef.current.ask).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

it("NEX-M6-01: a spoken turn records llm_done and playback_end and emits its latency trace only after playback ends", async () => {
  resetLatencyTraceForTests();
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  beginLatencyTrace(0);
  const generated = deferred();
  const playback = deferred();
  const stream = { push: vi.fn(), finish: vi.fn(() => playback.promise), cancel: vi.fn(async () => {}) };
  tts.beginStream.mockResolvedValue(stream);
  tts.speak.mockReset();
  let request, api;
  const ref = current => ({ current });
  const props = {
    brainRef: ref({ ask: vi.fn((...args) => { request = args[4]; return generated.promise; }) }),
    busyRef: ref(false), userInteractedRef: ref(false), mutedRef: ref(false), voiceMarksRef: ref({ heardAt: 1 }),
    phoneTaskStopRef: ref(false), turnAbortRef: ref(null), storedRef: ref({ tts: "edge", language: "fa", ttsVoice: "fa-IR-DilaraNeural" }),
    pcRef: ref(null), pcCommandRef: ref(null), setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(),
    beginChat: async () => ({ request: {}, showReply: vi.fn(), finish: async () => {} }),
  };
  function Harness() { api = useChatTurns(props); return null; }
  let tree, work;
  await act(async () => { tree = create(createElement(Harness)); });
  await act(async () => { work = api.sendMessage("سلام"); });
  await act(async () => request.onReplyApproved("پاسخ معتبر."));
  await act(async () => { generated.resolve("پاسخ معتبر."); });
  const traceLogs = () => info.mock.calls.filter(call => String(call[0]).includes("[NEX: latency]"));
  expect(traceLogs()).toHaveLength(0); // playback still running: the trace is still open
  await act(async () => { playback.resolve(); await work; });
  expect(traceLogs()).toHaveLength(1);
  const snapshot = JSON.parse(String(traceLogs()[0][1]));
  const points = snapshot.samples.map(sample => sample.point);
  expect(points).toEqual(expect.arrayContaining(["llm_done", "playback_end"]));
  expect(points.indexOf("llm_done")).toBeLessThan(points.indexOf("playback_end"));
  info.mockRestore();
  await act(async () => tree.unmount());
  resetLatencyTraceForTests();
});
