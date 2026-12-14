import { expect, test } from "bun:test";
import type { AgentChannel, ChannelSummary } from "@/lib/channels/queries";
import {
  canFollowTurn,
  channelIsBusy,
  followRow,
  JOIN_RETRY_DELAYS_MS,
} from "@/lib/copilot/use-follow-turn";

/**
 * #489: the two pure decisions behind the follow hook. The join itself is proven on the mounted app
 * with two browser contexts; these are the gates that keep it from joining this tab's own turn,
 * from opening a second join, or from hammering the gateway.
 */

function summary(patch: Partial<ChannelSummary> = {}): ChannelSummary {
  return {
    active: true,
    agentIds: ["bot"],
    createdAt: "2026-11-24T12:00:00.000Z",
    id: "channel-1",
    lastMessage: null,
    lastMessageAgentId: null,
    lastMessageAt: null,
    lastReadAt: null,
    name: "Conversa",
    pinned: false,
    summary: null,
    threadId: "thread-1",
    ...patch,
  };
}

test("a channel is busy from either the turn flag or the work it waits on", () => {
  expect(channelIsBusy([summary()], "channel-1")).toBe(false);
  expect(channelIsBusy([summary({ busy: true })], "channel-1")).toBe(true);
  expect(
    channelIsBusy(
      [
        summary({
          work: [
            {
              botId: "helper",
              botName: null,
              kind: "handoff",
              key: "k",
              since: "2026-11-24T12:00:00.000Z",
            },
          ],
        }),
      ],
      "channel-1",
    ),
  ).toBe(true);
  expect(channelIsBusy(undefined, "channel-1")).toBe(false);
  expect(channelIsBusy([summary()], "other")).toBe(false);
});

function detail(patch: Partial<AgentChannel> = {}): AgentChannel {
  return {
    active: true,
    agentIds: ["bot"],
    id: "channel-1",
    lastMessageAt: "2026-11-24T12:00:00.000Z",
    name: "Conversa",
    threadId: "thread-1",
    ...patch,
  };
}

test("a busy detail still follows when the roster event was lost", () => {
  const row = followRow(detail({ busy: true, work: [] }), undefined);
  expect(row?.busy).toBe(true);
  expect(channelIsBusy(row ? [row] : undefined, "channel-1")).toBe(true);
});

test("the detail's last line wins over a stale roster line", () => {
  const listed = summary({
    lastMessage: "linha velha",
    lastMessageAgentId: "bot",
    lastMessageAt: "2026-11-24T12:00:00.000Z",
  });
  const row = followRow(
    detail({
      lastMessage: "linha nova",
      lastMessageAgentId: null,
      lastMessageAt: "2026-11-24T12:00:01.000Z",
    }),
    listed,
  );
  expect(row).toMatchObject({
    lastMessage: "linha nova",
    lastMessageAgentId: null,
    lastMessageAt: "2026-11-24T12:00:01.000Z",
  });
});

test("without a detail read the roster row is still the fallback", () => {
  const listed = summary({ busy: true });
  expect(followRow(undefined, listed)).toBe(listed);
});

test("a follow starts only for another turn, when free and past the retry gap", () => {
  const base = {
    active: false,
    attempt: 0,
    busy: true,
    lastAttempt: 0,
    now: 10_000,
    ownsTurn: false,
  };
  expect(canFollowTurn(base)).toBe(true);
  expect(canFollowTurn({ ...base, busy: false })).toBe(false);
  // This tab's own turn is already streaming here.
  expect(canFollowTurn({ ...base, ownsTurn: true })).toBe(false);
  // One join at a time.
  expect(canFollowTurn({ ...base, active: true })).toBe(false);
  // The retry gap keeps a socket patch storm from opening a join per cache event.
  expect(canFollowTurn({ ...base, lastAttempt: 9_800 })).toBe(false);
  // The retry list is a cap: a roster that stays busy forever does not retry forever.
  expect(canFollowTurn({ ...base, attempt: JOIN_RETRY_DELAYS_MS.length })).toBe(
    false,
  );
});
