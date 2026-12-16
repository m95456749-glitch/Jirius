import { base64ToBytes } from "../tools/base64";
import { resilientFetch } from "../tools/httpClient";

/** Gemini's dedicated TTS model: online synthesis, Persian support, and PCM streaming. */
export const GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
export const GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const GEMINI_TTS_SAMPLE_RATE = 24_000;

export interface GeminiTtsOptions {
  apiKey: string;
  text: string;
  language: string;
  voice: "Kore" | "Charon";
  signal?: AbortSignal;
  fetcher?: typeof resilientFetch;
}

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
}

function errorMessage(body: unknown): string {
  if (!body || typeof body !== "object") return "The service returned an invalid error response.";
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") return error.slice(0, 240);
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim().slice(0, 240);
  }
  return "The service rejected the speech request.";
}

/** Pull complete SSE `data:` records from an arbitrary network chunk boundary. */
function takeSseRecords(input: string, flush = false): { records: string[]; rest: string } {
  const lines = input.split(/\r?\n/);
  const rest = flush ? "" : (lines.pop() ?? "");
  const records: string[] = [];
  let data: string[] = [];

  for (const line of lines) {
    if (line === "") {
      if (data.length) records.push(data.join("\n"));
      data = [];
    } else if (line.startsWith("data:")) {
      data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (flush && data.length) records.push(data.join("\n"));
  return { records, rest };
}

interface GeminiStreamEvent {
  event_type?: string;
  error?: unknown;
  delta?: { type?: string; data?: unknown };
}

function* decodeRecords(records: string[]): Generator<Uint8Array> {
  for (const record of records) {
    if (!record || record === "[DONE]") continue;
    let event: GeminiStreamEvent;
    try {
      const parsed: unknown = JSON.parse(record);
      if (!parsed || typeof parsed !== "object") throw new Error("invalid event");
      event = parsed as GeminiStreamEvent;
    } catch {
      throw new Error("Gemini TTS returned malformed streaming data.");
    }
    if (event?.event_type === "error" || event?.error) {
      throw new Error(errorMessage(event));
    }
    const delta = event?.delta;
    if (
      event?.event_type === "step.delta" &&
      delta?.type === "audio" &&
      typeof delta.data === "string"
    ) {
      const bytes = base64ToBytes(delta.data);
      if (bytes.byteLength) yield bytes;
    }
  }
}

/**
 * Stream Gemini TTS's headerless signed 16-bit little-endian PCM frames.
 * Text, API key and synthesis config travel in the HTTPS request body/headers;
 * assistant text is never added to a URL or logged here.
 */
export async function* streamGeminiTtsAudio({
  apiKey,
  text,
  language,
  voice,
  signal,
  fetcher = resilientFetch as typeof fetch,
}: GeminiTtsOptions): AsyncGenerator<Uint8Array> {
  const cleanKey = apiKey.trim();
  const cleanText = text.trim();
  if (!cleanKey) throw new Error("Add a Gemini API key in Settings before enabling Gemini TTS.");
  if (!cleanText) return;
  abortIfNeeded(signal);

  const style =
    language === "fa"
      ? "Speak in natural, clear Iranian Persian with a warm, conversational assistant tone. Read the transcript exactly; do not translate, summarize, or add words."
      : "Speak in a warm, clear, conversational assistant tone. Read the transcript exactly; do not translate, summarize, or add words.";
  const body = {
    model: GEMINI_TTS_MODEL,
    input: [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: cleanText,
            annotations: [{ type: "speech_metadata", style }],
          },
        ],
      },
    ],
    response_format: { type: "audio", mime_type: "audio/l16", sample_rate: GEMINI_TTS_SAMPLE_RATE },
    generation_config: { speech_config: [{ voice }] },
    stream: true,
  };
  const response = await fetcher(
    GEMINI_TTS_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": cleanKey,
      },
      body: JSON.stringify(body),
      signal,
    },
    180_000,
  );

  if (!response.ok) {
    let detail = "";
    try {
      detail = errorMessage(await response.json());
    } catch {
      /* no response body */
    }
    throw new Error(`Gemini TTS request failed (${response.status}): ${detail}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Gemini TTS did not return a readable audio stream.");

  const decoder = new TextDecoder();
  let buffer = "";
  let audioChunks = 0;
  try {
    while (true) {
      abortIfNeeded(signal);
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = takeSseRecords(buffer);
      buffer = parsed.rest;
      for (const audio of decodeRecords(parsed.records)) {
        abortIfNeeded(signal);
        audioChunks += 1;
        yield audio;
      }
    }
    buffer += decoder.decode();
    const parsed = takeSseRecords(buffer, true);
    for (const audio of decodeRecords(parsed.records)) {
      abortIfNeeded(signal);
      audioChunks += 1;
      yield audio;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* stream already closed/aborted */
    }
    reader.releaseLock();
  }
  abortIfNeeded(signal);
  if (!audioChunks) throw new Error("Gemini TTS finished without returning audio.");
}

/** Chunk long replies at sentence boundaries while keeping UTF-8 requests bounded. */
export function splitTtsText(text: string, maxBytes = 3_500): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const encoder = new TextEncoder();
  const sentences = clean.match(/[^.!?؟۔;؛]+[.!?؟۔;؛]+(?:\s+|$)|[^.!?؟۔;؛]+$/gu) ?? [clean];
  const chunks: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };
  for (const sentence of sentences) {
    const part = sentence.trim();
    const candidate = current ? `${current} ${part}` : part;
    if (encoder.encode(candidate).byteLength <= maxBytes) {
      current = candidate;
      continue;
    }
    push();
    if (encoder.encode(part).byteLength <= maxBytes) {
      current = part;
      continue;
    }
    // A single unusually long sentence: break only at whitespace, never inside UTF-8.
    let wordRun = "";
    const flushWordRun = () => {
      if (wordRun) chunks.push(wordRun);
      wordRun = "";
    };
    for (const word of part.split(/\s+/u)) {
      if (encoder.encode(word).byteLength > maxBytes) {
        flushWordRun();
        // Even a single URL/code-like token is bounded, without splitting a UTF-16 surrogate pair.
        let characters = "";
        for (const character of word) {
          if (characters && encoder.encode(characters + character).byteLength > maxBytes) {
            chunks.push(characters);
            characters = character;
          } else {
            characters += character;
          }
        }
        wordRun = characters;
        continue;
      }
      const next = wordRun ? `${wordRun} ${word}` : word;
      if (wordRun && encoder.encode(next).byteLength > maxBytes) {
        flushWordRun();
        wordRun = word;
      } else {
        wordRun = next;
      }
    }
    current = wordRun;
  }
  push();
  return chunks;
}
