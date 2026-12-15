import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { useChatTurns } from "./useChatTurns";
const tts = vi.hoisted(() => ({ beginStream: vi.fn(), speak: vi.fn() }));
vi.mock("../../brain/platform/webspeech", () => ({ webSpeechTTS: tts }));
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
