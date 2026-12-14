import { describe, expect, test } from "bun:test";
import type {
  AgentChannel,
  ChannelPage,
  ChannelSummary,
  ChannelWork,
} from "../src/lib/channels/queries";
import {
  applyBusyToChannel,
  applyChannelEvent,
  type ChannelActivityEvent,
} from "../src/lib/channels/use-channel-events";

/**
 * THE TWO WAYS OF THE SAME ANNOUNCEMENT (#454): the page cache draws the roster, the detail query
 * draws the open conversation, and both come through `applyBusyToChannel`. A turn id that sticks in
 * one of them is a working line that never leaves the screen, so every sequence is proved on both.
 */
function channel(
  id: string,
  overrides: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: id,
    agentIds: [],
    threadId: `thread-${id}`,
    active: true,
    summary: null,
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...overrides,
  };
}

function page(row: ChannelSummary) {
  const data = {
    pages: [{ channels: [row], nextCursor: null }] as ChannelPage[],
    pageParams: [""],
  };
  return data;
}

function event(
  overrides: Partial<ChannelActivityEvent> & { channelId: string },
): ChannelActivityEvent {
  return {
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    ...overrides,
  };
}

/** The same event through both ways, returning the row each one produced. */
function bothWays(
  row: ChannelSummary,
  activity: ChannelActivityEvent,
): { list: ChannelSummary; detail: AgentChannel } {
  const patched = applyChannelEvent(page(row), activity);
  if (patched === "unknown") throw new Error("the channel is not in the cache");
  const list = patched.pages[0]?.channels[0];
  if (!list) throw new Error("the row left the page");
  return { list, detail: applyBusyToChannel(row, activity) };
}

describe("a named turn through the page cache and the open conversation", () => {
  test("id on then id off ends idle in both", () => {
    const start = bothWays(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "turn-a" }),
    );
    expect(start.list.busy).toBe(true);
    expect(start.detail.busy).toBe(true);
    expect(start.list.busyTurns).toEqual(["turn-a"]);
    expect(start.detail.busyTurns).toEqual(["turn-a"]);

    const end = bothWays(
      start.list,
      event({ channelId: "a", busy: false, turnId: "turn-a" }),
    );
    expect(end.list.busy).toBe(false);
    expect(end.detail.busy).toBe(false);
    expect(end.list.busyTurns).toEqual([]);
    expect(end.detail.busyTurns).toEqual([]);
  });

  test("id on, bare on/off, id off: idle in both, and the bare only says what it said", () => {
    const started = bothWays(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "turn-a" }),
    );
    const bareOn = bothWays(
      started.list,
      event({ channelId: "a", busy: true }),
    );
    expect(bareOn.list.busy).toBe(true);

    const bareOff = bothWays(
      bareOn.list,
      event({ channelId: "a", busy: false }),
    );
    expect(bareOff.list.busy).toBe(true); // the named turn is still there

    const ended = bothWays(
      bareOff.list,
      event({ channelId: "a", busy: false, turnId: "turn-a" }),
    );
    expect(ended.list.busy).toBe(false);
    expect(ended.detail.busy).toBe(false);
  });

  test("two named turns: the end of one does not clear the other", () => {
    const first = bothWays(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "turn-a" }),
    );
    const second = bothWays(
      first.list,
      event({ channelId: "a", busy: true, turnId: "turn-b" }),
    );
    const ended = bothWays(
      second.list,
      event({ channelId: "a", busy: false, turnId: "turn-a" }),
    );

    expect(ended.list.busy).toBe(true);
    expect(ended.detail.busy).toBe(true);
    expect(ended.list.busyTurns).toEqual(["turn-b"]);
  });

  test("a routine read as busy stops when its end arrives with an empty work list", () => {
    const work = [
      { kind: "routine" as const, key: "routine-1" },
    ] as unknown as ChannelWork[];
    const read = channel("a", { busy: true, work });
    const ended = bothWays(
      read,
      event({ channelId: "a", busy: false, turnId: "routine-1", work: [] }),
    );

    expect(ended.list.busy).toBe(false);
    expect(ended.detail.busy).toBe(false);
    expect(ended.list.work).toEqual([]);
  });

  test("the end of one turn keeps working while work still lists another", () => {
    const work = [
      { kind: "handoff" as const, key: "a" },
      { kind: "handoff" as const, key: "b" },
    ] as unknown as ChannelWork[];
    const read = channel("a", { busy: true, work });
    const halfway = bothWays(
      read,
      event({ channelId: "a", busy: false, turnId: "turn-a", work: [work[1]] }),
    );

    expect(halfway.list.busy).toBe(true);
    expect(halfway.detail.busy).toBe(true);

    const ended = bothWays(
      halfway.list,
      event({ channelId: "a", busy: false, turnId: "turn-b", work: [] }),
    );
    expect(ended.list.busy).toBe(false);
    expect(ended.detail.busy).toBe(false);
  });

  test("an empty work list arriving before the end does not clear the named turn", () => {
    const started = bothWays(
      channel("a", {
        busy: true,
        work: [{ kind: "routine", key: "r" }] as unknown as ChannelWork[],
      }),
      event({ channelId: "a", busy: true, turnId: "turn-a" }),
    );
    expect(started.list.busy).toBe(true);

    const emptied = bothWays(started.list, event({ channelId: "a", work: [] }));
    expect(emptied.list.busy).toBe(true);

    const ended = bothWays(
      emptied.list,
      event({ channelId: "a", busy: false, turnId: "turn-a" }),
    );
    expect(ended.list.busy).toBe(false);
  });

  test("a reloaded row with no turns and no work is idle", () => {
    const read = channel("a", { busy: false, work: [] });
    const ended = bothWays(read, event({ channelId: "a", busy: false }));

    expect(ended.list.busy).toBe(false);
    expect(ended.detail.busy).toBe(false);
  });

  test("an event with no id leaves the row exactly as it was", () => {
    const row = channel("a", { lastMessage: "Said something." });
    const patched = bothWays(row, event({ channelId: "a", busy: true }));

    expect(patched.list).toEqual({ ...row, busy: true });
    expect(patched.detail).toEqual({ ...row, busy: true });
  });
});
