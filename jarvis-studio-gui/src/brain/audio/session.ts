/** Transient foreground audio lifecycle; never persisted as ConversationContext. */

export type AudioSessionPhase = "idle" | "listening" | "transcribing" | "speaking" | "recovering";

export interface AudioSessionState {
  sessionId: string;
  phase: AudioSessionPhase;
  startedAtMs: number;
  /** Monotonic turn counter scoped only to this ephemeral audio session. */
  turn: number;
}
