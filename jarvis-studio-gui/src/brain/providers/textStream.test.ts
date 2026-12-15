import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../config";
import { GeminiProvider } from "./gemini";
import { OpenAICompatProvider } from "./openaiCompat";
import type { ChatOpts, LLMReply } from "./index";

vi.mock("../quota", () => ({ noteResponse: vi.fn(), onSuccess: vi.fn() }));
const route = { provider: "groq", model: "test", keyIndex: 0 };
const sse = (events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
// Exercise the transport decoders without requiring keys, network or the routing WASM core.
const openai = (events: unknown[], opts: ChatOpts = {}): Promise<LLMReply> => {
  const provider = new OpenAICompatProvider(DEFAULT_CONFIG, "groq");
  return Reflect.get(provider, "readTextStream").call(provider, sse(events), route, opts);
};
const gemini = (events: unknown[], opts: ChatOpts = {}): Promise<LLMReply> => {
  const provider = new GeminiProvider(DEFAULT_CONFIG);
  return Reflect.get(provider, "finalizeStream").call(provider, sse(events), "Gemini", route, opts);
};

describe("tool-free stream completion", () => {
  it("requires an explicit successful OpenAI finish, not just EOF", async () => {
    const text = { choices: [{ delta: { content: "Answer." } }] };
    await expect(openai([text])).rejects.toThrow("Incomplete");
    await expect(openai([text, { choices: [{ finish_reason: "stop" }] }])).resolves.toMatchObject({ text: "Answer.", toolCalls: [] });
  });
  it("rejects unexpected tool arguments and labels output-limit text", async () => {
    await expect(openai([{ choices: [{ delta: { tool_calls: [{ arguments: "secret" }] } }] }])).rejects.toThrow("Unexpected tool");
    await expect(openai([{ choices: [{ delta: { content: "Half" }, finish_reason: "length" }] }])).resolves.toMatchObject({ cutOff: true });
  });
  it("keeps repeated Gemini chunks and excludes thinking parts", async () => {
    const onTextDelta = vi.fn();
    const chunk = { candidates: [{ content: { parts: [{ text: "ha" }] } }] };
    await expect(gemini([
      { candidates: [{ content: { parts: [{ thought: true, text: "private" }] } }] },
      chunk, chunk,
      { candidates: [{ finishReason: "STOP" }] },
    ], { onTextDelta })).resolves.toMatchObject({ text: "haha", toolCalls: [] });
    expect(onTextDelta.mock.calls.flat().join("")).toBe("haha");
  });
  it("rejects Gemini EOF before its finish reason", async () => {
    await expect(gemini([{ candidates: [{ content: { parts: [{ text: "Half" }] } }] }])).rejects.toThrow();
  });
});
