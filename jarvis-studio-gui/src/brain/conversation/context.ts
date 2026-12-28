/** Durable conversation-domain context. Deliberately independent from mic/player session state. */

export type ConversationLanguage = "fa" | "en" | "auto";

export interface ConversationContext {
  conversationId: string;
  languagePreference: ConversationLanguage;
  /** Bounded plain-text facts returned by ConversationMemoryApi; never executable instructions. */
  shortTermMemory: readonly string[];
}

export interface ConversationMemoryApi {
  getContext(conversationId: string): ConversationContext;
  setLanguagePreference(conversationId: string, language: ConversationLanguage): void;
  remember(conversationId: string, observation: string): void;
  clear(conversationId: string): void;
}
