import { describe, expect, it, vi } from "vitest";

vi.mock("../tools/httpClient", () => ({ resilientFetch: vi.fn() }));

import { GEMINI_TTS_MODEL, GEMINI_TTS_URL, splitTtsText, streamGeminiTtsAudio } from "./geminiTts";

function toBase64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

function responseFromChunks(parts: Uint8Array[]): Response {
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index >= parts.length) controller.close();
        else controller.enqueue(parts[index++]);
      },
    }),
  );
}

function concat(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

describe("Gemini streaming TTS transport", () => {
  it("posts the transcript in the v1beta body and decodes audio across SSE chunk boundaries", async () => {
    const audio = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const event = JSON.stringify({
      event_type: "step.delta",
      delta: { type: "audio", data: toBase64(Array.from(audio)) },
    });
    const sse = `event: step.delta\ndata: ${event}\n\n`;
    const encoded = new TextEncoder().encode(sse);
    const response = responseFromChunks([
      encoded.slice(0, 7),
      encoded.slice(7, 29),
      encoded.slice(29, 51),
      encoded.slice(51),
    ]);
    const fetcher = vi.fn(
      async (_url: string, _init: RequestInit) => response,
    ) as unknown as typeof import("../tools/httpClient").resilientFetch;
    const received: Uint8Array[] = [];

    for await (const chunk of streamGeminiTtsAudio({
      apiKey: "test-key",
      text: "سلام",
      language: "fa",
      voice: "Kore",
      fetcher,
    }))
      received.push(chunk);

    expect(concat(received)).toEqual(audio);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const call = vi.mocked(fetcher).mock.calls[0]!;
    const url = call[0];
    const init = call[1]!;
    expect(url).toBe(GEMINI_TTS_URL);
    expect(init.headers).toMatchObject({ "x-goog-api-key": "test-key" });
    expect(url).not.toContain("test-key");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: GEMINI_TTS_MODEL,
      stream: true,
      input: [{ type: "user_input", content: [{ type: "text", text: "سلام" }] }],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24_000 },
      generation_config: { speech_config: [{ voice: "Kore" }] },
    });
  });

  it("surfaces structured provider errors without treating them as audio", async () => {
    const payload = new TextEncoder().encode(
      `data: ${JSON.stringify({ event_type: "error", error: { message: "quota denied" } })}\n\n`,
    );
    const fetcher = vi.fn(async () =>
      responseFromChunks([payload]),
    ) as unknown as typeof import("../tools/httpClient").resilientFetch;
    const pending = (async () => {
      for await (const _chunk of streamGeminiTtsAudio({
        apiKey: "test-key",
        text: "Hello",
        language: "en",
        voice: "Kore",
        fetcher,
      })) {
        /* error expected */
      }
    })();
    await expect(pending).rejects.toThrow("quota denied");
  });

  it("splits long Persian replies only on word boundaries and respects UTF-8 byte caps", () => {
    const text = `سلام. ${"دوست ".repeat(35)}خوب؟`;
    const chunks = splitTtsText(text, 32);
    const encoder = new TextEncoder();
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((part) => encoder.encode(part).length <= 32)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " ").trim());
  });
});
