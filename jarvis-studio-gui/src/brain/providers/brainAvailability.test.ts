import { afterEach, expect, it, vi } from "vitest";
vi.mock("../core", () => ({ coreCall: () => [] }));
vi.mock("../modelRanker", () => ({ recordDiscovered: vi.fn() }));
vi.mock("../tools/httpClient", () => ({ platformFetch: () => globalThis.fetch }));
import { discoverModels } from "./models";
import { OPENAI_COMPAT } from "./openaiCompat";

afterEach(() => vi.unstubAllGlobals());
it("exposes Llama 3.3 70B when Groq returns an empty usable model list", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
  const groups = await discoverModels({ groq: "test-key" });
  expect(groups.flatMap(g => g.opts)).toContainEqual(expect.objectContaining({ value: "llama-3.3-70b-versatile" }));
});
it("keeps the existing OpenRouter tool-capable API route for discovered DeepSeek models", () => {
  expect(OPENAI_COMPAT.openrouter.chatUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(OPENAI_COMPAT.openrouter.forceChoice).toBe("required");
});
