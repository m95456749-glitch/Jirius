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
import { buildTurnRequest, SENT_HISTORY_TURNS } from "./turnContext";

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
});
