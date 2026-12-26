import { describe, expect, it } from "vitest";
import { LocalConversationMemoryApi } from "./memoryApi";

function memory() {
  const data = new Map<string, string>();
  return {
    api: new LocalConversationMemoryApi({
      get: (key) => data.get(key) ?? null,
      set: (key, value) => { data.set(key, value); },
      remove: (key) => { data.delete(key); },
    }),
  };
}

describe("conversation context and memory contract", () => {
  it("persists language and bounded short-term memory locally, separate from audio session state", () => {
    const { api } = memory();
    api.setLanguagePreference("chat-a", "fa");
    api.remember("chat-a", "first fact");
    expect(api.getContext("chat-a")).toEqual({
      conversationId: "chat-a",
      languagePreference: "fa",
      shortTermMemory: ["first fact"],
    });
    expect(api.getContext("chat-b")).toEqual({
      conversationId: "chat-b",
      languagePreference: "auto",
      shortTermMemory: [],
    });
    api.clear("chat-a");
    expect(api.getContext("chat-a").shortTermMemory).toEqual([]);
  });

  it("bounds retained memories and does not persist blank observations", () => {
    const { api } = memory();
    for (let i = 0; i < 9; i++) api.remember("chat", `item ${i}`);
    api.remember("chat", "   ");
    const context = api.getContext("chat");
    expect(context.shortTermMemory).toHaveLength(6);
    expect(context.shortTermMemory[0]).toBe("item 3");
    expect(context.shortTermMemory[5]).toBe("item 8");
  });
});
