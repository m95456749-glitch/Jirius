/* Busy refusal and busy release for the real useChatTurns hook. Refs are created once,
 * outside the component, so every render shares the same busy flag. External work
 * (brain, beginChat persistence) is mocked. */
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../brain/platform/webspeech", () => ({
  webSpeechTTS: { beginStream: vi.fn(async () => null), speak: vi.fn(async () => {}) },
  prewarmEdgeSpeech: vi.fn(),
}));
vi.mock("../../../brain/workflow", () => ({ WorkflowJournal: class { list() { return []; } } }));
vi.mock("../../../brain/turnTiming", () => ({ timingLine: () => "timing" }));

const { useChatTurns } = await import("../useChatTurns");

function mount({ beginChat, busy = false }) {
  const refs = {
    busyRef: { current: busy }, brainRef: { current: { ask: vi.fn(async () => "ok"), resumeWorkflow: vi.fn() } },
    userInteractedRef: { current: false }, mutedRef: { current: true }, voiceMarksRef: { current: null },
    phoneTaskStopRef: { current: false }, turnAbortRef: { current: null }, storedRef: { current: { tts: "android", language: "en" } },
    pcRef: { current: null }, pcCommandRef: { current: null }, companionNoteRef: { current: null },
  };
  const ctx = { api: null };
  function Harness() {
    ctx.api = useChatTurns({
      ...refs, setStatus: vi.fn(), pushWarning: vi.fn(), sendConfig: vi.fn(), beginChat,
    });
    return null;
  }
  return { ctx, refs, Harness };
}

describe("busy refusal is reported; busy is always released", () => {
  it("a refused sendMessage (chat busy) returns false and opens no chat turn", async () => {
    const beginChat = vi.fn(async () => { throw new Error("must not run"); });
    const { ctx, Harness } = mount({ beginChat, busy: true });
    let tree;
    await act(async () => { tree = create(createElement(Harness)); });
    let result;
    await act(async () => { result = await ctx.api.sendMessage("سلام"); });
    expect(result).toBe(false);
    expect(beginChat).not.toHaveBeenCalled();
    await act(async () => { tree.unmount(); });
  });

  it("resumeWorkflowTask releases busy when beginChat rejects", async () => {
    const beginChat = vi.fn(async () => { throw new Error("history store unavailable"); });
    const { ctx, refs, Harness } = mount({ beginChat });
    let tree;
    await act(async () => { tree = create(createElement(Harness)); });
    await act(async () => {
      await expect(ctx.api.resumeWorkflowTask({ goal: "g", workflowId: "w" }, "tok")).rejects.toThrow();
    });
    expect(refs.busyRef.current, "busy must not stay set after a failed start").toBe(false);
    await act(async () => { tree.unmount(); });
  });
});
