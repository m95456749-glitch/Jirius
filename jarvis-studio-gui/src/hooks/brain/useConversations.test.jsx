import { createElement } from "react";
import { create, act } from "react-test-renderer";
import { it, expect, vi } from "vitest";
import { useConversations } from "./useConversations";

it("greets once in Persian using Edge Dilara, without waiting for an LLM key", async () => {
  const speak = vi.fn();
  const setMessages = vi.fn();
  const props = { memoryRef: { current: { listRecents: async () => [], recentChatTurns: async () => [] } }, setMessages, restoreChat: () => [], removeChatActivity: vi.fn(), speak, hasKey: false };
  function Hook() { useConversations(props); return null; }
  let view;
  await act(async () => { view = create(createElement(Hook)); });
  expect(speak).toHaveBeenCalledExactlyOnceWith("سلام! نکس آماده‌ست، در خدمتم.", { engine: "edge", language: "fa", voice: "fa-IR-DilaraNeural" });
  expect(setMessages.mock.calls.at(-1)[0]([])[0].text).toBe("سلام! نکس آماده‌ست، در خدمتم.");
  await act(async () => { view.update(createElement(Hook)); });
  expect(speak).toHaveBeenCalledTimes(1);
  await act(async () => view.unmount());
});
