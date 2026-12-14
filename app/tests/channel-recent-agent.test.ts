import { describe, expect, test } from "bun:test";
import type { ChannelSummary } from "@/lib/channels/queries";
import { lastUsedAgentId } from "@/lib/channels/recent-agent";

function channel(
  id: string,
  agentIds: string[],
  at: string,
  lastMessageAgentId: string | null = null,
): ChannelSummary {
  return {
    id,
    name: id,
    agentIds,
    threadId: `${id}-thread`,
    active: true,
    lastMessageAt: at,
    summary: null,
    lastMessage: null,
    lastMessageAgentId,
    createdAt: at,
    pinned: false,
    lastReadAt: null,
  };
}

describe("the agent a new conversation opens with", () => {
  test("is the one from the most recent conversation, not the first in the roster", () => {
    expect(
      lastUsedAgentId([
        channel("older", ["first-bot"], "2026-11-10T09:00:00.000Z"),
        channel("newer", ["second-bot"], "2026-11-12T09:00:00.000Z"),
      ]),
    ).toBe("second-bot");
  });

  test("a group names the agent that answered last, or its first agent", () => {
    expect(
      lastUsedAgentId([
        channel(
          "group",
          ["first-bot", "second-bot"],
          "2026-11-12T09:00:00.000Z",
          "second-bot",
        ),
      ]),
    ).toBe("second-bot");
    expect(
      lastUsedAgentId([
        channel(
          "group",
          ["first-bot", "second-bot"],
          "2026-11-12T09:00:00.000Z",
          "relay-bot",
        ),
      ]),
    ).toBe("first-bot");
    expect(
      lastUsedAgentId([
        channel(
          "group",
          ["first-bot", "second-bot"],
          "2026-11-12T09:00:00.000Z",
        ),
      ]),
    ).toBe("first-bot");
  });

  test("a conversation nobody wrote in yet counts by when it was made", () => {
    expect(
      lastUsedAgentId([
        channel("old", ["first-bot"], "2026-11-11T09:00:00.000Z"),
        {
          ...channel("fresh", ["second-bot"], "2026-11-12T09:00:00.000Z"),
          lastMessageAt: null,
          createdAt: "2026-11-12T10:00:00.000Z",
        },
      ]),
    ).toBe("second-bot");
  });

  test("no history names nobody, so the caller falls back to the roster", () => {
    expect(lastUsedAgentId(undefined)).toBeUndefined();
    expect(lastUsedAgentId([])).toBeUndefined();
  });
});
