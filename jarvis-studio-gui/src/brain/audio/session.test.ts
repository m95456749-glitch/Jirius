import { describe, expect, it } from "vitest";
import type { AudioSessionState } from "./session";
import type { ConversationContext } from "../conversation/context";

describe("audio session lifetime contract", () => {
  it("models transient capture independently from durable conversation context", () => {
    const session: AudioSessionState = { sessionId: "audio-1", phase: "listening", startedAtMs: 10, turn: 1 };
    const conversation: ConversationContext = { conversationId: "chat-1", languagePreference: "fa", shortTermMemory: [] };
    expect("sessionId" in session).toBe(true);
    expect("sessionId" in conversation).toBe(false);
    expect(session.phase).toBe("listening");
    expect(conversation.languagePreference).toBe("fa");
  });
});
