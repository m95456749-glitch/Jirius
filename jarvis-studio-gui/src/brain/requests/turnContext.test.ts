import { describe, expect, it, vi } from "vitest";

vi.mock("../conversation", () => ({
  conversationObjective: (messages: { role: string; content: string }[]) =>
    [...messages].reverse().find((message) => message.role === "user")?.content ?? "",
  withToolTrace: (history: unknown[]) => history,
}));
vi.mock("../routes", () => ({ routesFor: () => [] }));
vi.mock("../taskGuidance", () => ({ taskGuidanceFor: () => "" }));
vi.mock("../skillStore", () => ({ skillPromptFor: () => "" }));

import { DEFAULT_CONFIG } from "../config";
import type { DispatchDeps } from "../tools/dispatch";
import type { BrainContext } from "./context";
import {
  buildTurnRequest,
  canStreamWithoutTools,
  SENT_HISTORY_TURNS,
  SPOKEN_HISTORY_TURNS,
} from "./turnContext";

describe("tool-free streaming eligibility", () => {
  it("allows ordinary knowledge questions and short conversational follow-ups", () => {
    expect(canStreamWithoutTools("Why is the sky blue?", [])).toBe(true);
    expect(canStreamWithoutTools("Could you explain that simply?", [])).toBe(true);
  });

  it("keeps live/device/action requests on the validated tool path", () => {
    for (const text of [
      "چراغ‌قوه رو روشن کن",
      "صدا رو کم کن",
      "صدا رو زیاد کن",
      "برنامه تلگرام رو باز کن",
      "What is the weather today?",
      "Open Settings on my phone",
      "Remember that I prefer tea",
      "الان ساعت چنده؟",
      "لطفاً برای فردا یادآوری بگذار",
    ]) {
      expect(canStreamWithoutTools(text, [])).toBe(false);
    }
  });

  it("does not stream attachments, scoped work, or a conversation with tool history", () => {
    const traced = [{
      role: "assistant" as const,
      content: "Done",
      trace: [{ name: "set_timer", args: {}, ok: true, summary: "Timer set." }],
    }];
    expect(canStreamWithoutTools("What does that mean?", [], undefined, true)).toBe(false);
    expect(canStreamWithoutTools("What does that mean?", [], { context: "scoped" })).toBe(false);
    expect(canStreamWithoutTools("What does that mean?", traced)).toBe(false);
  });
});

describe("buildTurnRequest conversation window", () => {
  it("sends only the latest four user/assistant exchanges and excludes the live UI turn", async () => {
    const stored = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `history-${index}`,
    }));
    const recentTurns = vi.fn(async (limit = stored.length) => stored.slice(-limit));
    const memory = {
      facts: vi.fn(async () => []),
      recentTurns,
    };
    const platform = { toolAvailability: vi.fn(async () => ({})) };
    const context = { memory, platform } as unknown as BrainContext;
    const request = { userId: "current-user", replyId: "current-reply" };

    const result = await buildTurnRequest(
      context,
      DEFAULT_CONFIG,
      { remote: null, tv: null } as unknown as DispatchDeps,
      "A new request",
      undefined,
      { context: "history test" },
      request,
      true,
    );

    expect(SENT_HISTORY_TURNS).toBe(8);
    expect(recentTurns).toHaveBeenCalledWith(8, ["current-user", "current-reply"]);
    const messages = result.messages.map(({ content }) => content ?? "").join("\n");
    expect(messages).toContain("history-12");
    expect(messages).toContain("history-19");
    expect(messages).not.toContain("history-11");
    expect(messages).not.toContain("history-0");
    expect(result.messages.at(-1)).toMatchObject({ role: "user", content: "A new request" });
  });

  it("sends a spoken turn only the last two exchanges so its first token arrives sooner", async () => {
    expect(SPOKEN_HISTORY_TURNS).toBe(4);
    const stored = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `history-${index}`,
    }));
    const recentTurns = vi.fn(async (limit = stored.length) => stored.slice(-limit));
    const context = {
      memory: { facts: vi.fn(async () => []), recentTurns },
      platform: { toolAvailability: vi.fn(async () => ({})) },
    } as unknown as BrainContext;
    const result = await buildTurnRequest(
      context,
      DEFAULT_CONFIG,
      { remote: null, tv: null } as unknown as DispatchDeps,
      "سلام",
      undefined,
      { context: "history test" },
      { userId: "u", replyId: "r", spoken: true },
      true,
    );
    expect(recentTurns).toHaveBeenCalledWith(4, ["u", "r"]);
    const messages = result.messages.map(({ content }) => content ?? "").join("\n");
    expect(messages).toContain("history-16");
    expect(messages).toContain("history-19");
    expect(messages).not.toContain("history-15");
    expect(messages).not.toContain("history-0");
  });

  it("adds the companion cue and local memory block only when the request carries one", async () => {
    const memory = { facts: vi.fn(async () => []), recentTurns: vi.fn(async () => []) };
    const platform = { toolAvailability: vi.fn(async () => ({})) };
    const context = { memory, platform } as unknown as BrainContext;
    const base = { userId: "u", replyId: "r", spoken: true };
    const plain = await buildTurnRequest(
      context, DEFAULT_CONFIG, { remote: null, tv: null } as unknown as DispatchDeps,
      "سلام", undefined, { context: "x" }, base, true,
    );
    const plainNotes = plain.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    expect(plainNotes).not.toContain("CONVERSATIONAL CUE");
    expect(plainNotes).not.toContain("COMPANION MEMORY");

    const cued = await buildTurnRequest(
      context, DEFAULT_CONFIG, { remote: null, tv: null } as unknown as DispatchDeps,
      "دلم گرفته", undefined, { context: "x" },
      { ...base, companionNote: "CONVERSATIONAL CUE\nThe user's last words read as: غمگین." }, true,
    );
    const systemNotes = cued.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    expect(systemNotes).toContain("CONVERSATIONAL CUE");
    expect(systemNotes).toContain("غمگین");
  });
});
