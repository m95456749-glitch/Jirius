/* Transcript visibility for a spoken/typed request (Part A). The REAL useChatActivity.begin
 * (user bubble + history persistence) and the REAL useChatTurns.sendMessage are wired
 * together. External work is held by deferred promises: the assistant request, its TTS
 * playback, and history persistence. The test asserts what is visible while each is pending. */
import { createElement, useState } from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

const tts = vi.hoisted(() => ({ beginStream: vi.fn(), speak: vi.fn() }));
vi.mock("../../../brain/platform/webspeech", () => ({ webSpeechTTS: tts, prewarmEdgeSpeech: vi.fn() }));
vi.mock("../../../brain/workflow", () => ({ WorkflowJournal: class { list() { return []; } } }));
vi.mock("../../../brain/turnTiming", () => ({ timingLine: () => "timing" }));

const { useChatTurns } = await import("../useChatTurns");
const { useChatActivity } = await import("../../useChatActivity");

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const USER = "سلام نکس، تنظیمات را باز کن";

function setup({ persistence }) {
  const ctx = { messages: [], api: null, history: [], ask: null };
  // One stable brain for the whole test (a per-render mock would be a different spy).
  ctx.brain = { ask: vi.fn((...args) => { ctx.request = args[4]; return ctx.assistant.promise; }), executeAction: vi.fn() };
  const memoryRef = { current: {
    beginChatTurn: vi.fn(async (user, reply) => { ctx.history.push(user, reply); await persistence.promise; return true; }),
    updateChatTurn: vi.fn(async () => true),
  } };
  function Harness() {
    const [messages, setMessages] = useState([]);
    ctx.messages = messages;
    const { begin } = useChatActivity(memoryRef, setMessages, vi.fn());
    const ref = (current) => ({ current });
    const brain = ref(ctx.brain);
    ctx.api = useChatTurns({
      brainRef: brain, busyRef: ref(false), userInteractedRef: ref(false), mutedRef: ref(false),
      voiceMarksRef: ref({ heardAt: 1 }), phoneTaskStopRef: ref(false), turnAbortRef: ref(null),
      storedRef: ref({ tts: "edge", language: "fa" }), pcRef: ref(null), pcCommandRef: ref(null),
      setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(), beginChat: begin,
    });
    return null;
  }
  return { ctx, Harness, memoryRef };
}

describe("user transcript is committed before assistant generation and TTS (real begin + real sendMessage)", () => {
  it("shows the user bubble and a pending reply while the assistant and TTS are still pending, then cleans up", async () => {
    const persistence = deferred();
    const { ctx, Harness, memoryRef } = setup({ persistence });
    ctx.assistant = deferred();
    tts.beginStream.mockResolvedValue({ finish: vi.fn(async () => {}), cancel: vi.fn(async () => {}) });
    tts.speak.mockReset();
    let tree;
    await act(async () => { tree = create(createElement(Harness)); });
    let work;
    await act(async () => { work = ctx.api.sendMessage(USER); await Promise.resolve(); });

    // History persistence is still pending: the user bubble is already committed to chat.
    const userRows = () => ctx.messages.filter((m) => m.role === "user" && m.text === USER);
    expect(userRows()).toHaveLength(1);
    expect(ctx.messages.find((m) => m.role === "jarvis")?.streaming).toBe(true);
    expect(ctx.brain.ask).not.toHaveBeenCalled();

    // Persistence completes; the request goes out; the assistant is still generating.
    await act(async () => { persistence.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(ctx.brain.ask).toHaveBeenCalledTimes(1);
    expect(userRows()).toHaveLength(1);
    expect(ctx.messages.map((m) => m.role)).toEqual(["user", "jarvis"]);
    expect(ctx.messages[0].text).toBe(USER);
    expect(ctx.messages[1].streaming).toBe(true);

    // The assistant answers; TTS playback resolves; the turn settles.
    await act(async () => { ctx.assistant.resolve("باشه"); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await work; });
    expect(userRows()).toHaveLength(1);
    expect(ctx.messages.filter((m) => m.role === "jarvis")).toHaveLength(1);
    expect(ctx.messages.find((m) => m.role === "jarvis").text).toBe("باشه");
    expect(ctx.messages.find((m) => m.role === "jarvis").streaming).toBe(false);
    expect(ctx.history.filter((t) => t.role === "user" && t.content === USER)).toHaveLength(1);
    expect(memoryRef.current.beginChatTurn).toHaveBeenCalledTimes(1);
    await act(async () => { tree.unmount(); });
  });
});
