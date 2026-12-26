import type { ConversationContext, ConversationLanguage, ConversationMemoryApi } from "./context";
import type { MemoryKV } from "./longTermMemory";

const KEY = "nex.conversation.context.v1";
const MAX_CONVERSATIONS = 16;
const MAX_MEMORIES = 6;
const MAX_MEMORY_CHARS = 160;

type SavedContext = { languagePreference?: ConversationLanguage; shortTermMemory?: string[] };

/** Bounded, local-only implementation of the context contract; no model or audio state is stored. */
export class LocalConversationMemoryApi implements ConversationMemoryApi {
  constructor(private readonly kv: MemoryKV) {}

  private read(): Record<string, SavedContext> {
    try {
      const raw = this.kv.get(KEY);
      if (!raw) return {};
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      return value as Record<string, SavedContext>;
    } catch {
      return {};
    }
  }

  private write(data: Record<string, SavedContext>): void {
    try {
      const entries = Object.entries(data).slice(-MAX_CONVERSATIONS);
      this.kv.set(KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      /* storage unavailable: conversation continues without persistence */
    }
  }

  getContext(conversationId: string): ConversationContext {
    const saved = this.read()[conversationId] ?? {};
    const languagePreference = saved.languagePreference === "fa" || saved.languagePreference === "en"
      ? saved.languagePreference : "auto";
    const shortTermMemory = Array.isArray(saved.shortTermMemory)
      ? saved.shortTermMemory.filter((item): item is string => typeof item === "string").slice(-MAX_MEMORIES)
      : [];
    return { conversationId, languagePreference, shortTermMemory };
  }

  setLanguagePreference(conversationId: string, language: ConversationLanguage): void {
    const data = this.read();
    data[conversationId] = { ...data[conversationId], languagePreference: language };
    this.write(data);
  }

  remember(conversationId: string, observation: string): void {
    const text = observation.replace(/\s+/g, " ").trim().slice(0, MAX_MEMORY_CHARS);
    if (!text) return;
    const data = this.read();
    const previous = data[conversationId]?.shortTermMemory ?? [];
    data[conversationId] = { ...data[conversationId], shortTermMemory: [...previous, text].slice(-MAX_MEMORIES) };
    this.write(data);
  }

  clear(conversationId: string): void {
    const data = this.read();
    delete data[conversationId];
    this.write(data);
  }
}
