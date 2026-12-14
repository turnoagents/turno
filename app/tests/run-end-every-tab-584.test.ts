import { afterEach, describe, expect, test } from "bun:test";
import { noteOwnBusy, resetOwnBusy } from "../src/lib/channels/own-busy";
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
  withOwnTurnHeld,
} from "../src/lib/channels/use-channel-events";

/**
 * #584: the server says a run's end to every client. Another tab, or a phone, must stop saying
 * Working when the run ends, even though the named turn was announced by the tab that sent. A tab
 * that is between two runs of its own turn must keep Working until its own end says so.
 *
 * The two tabs are two caches here: the sender's named turn is in the roster the other tab holds,
 * and the server's bare end is what arrives without the sender.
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
  return {
    pages: [{ channels: [row], nextCursor: null }] as ChannelPage[],
    pageParams: [""],
  };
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

function bothWays(
  row: ChannelSummary,
  activity: ChannelActivityEvent,
): { list: ChannelSummary; detail: AgentChannel } {
  const patched = applyChannelEvent(page(row), activity, {
    clearNamedOnBareEnd: true,
  });
  if (patched === "unknown") throw new Error("the channel is not in the cache");
  const list = patched.pages[0]?.channels[0];
  if (!list) throw new Error("the row left the page");
  return {
    list,
    detail: applyBusyToChannel(row, activity, { clearNamedOnBareEnd: true }),
  };
}

afterEach(resetOwnBusy);

describe("a run's end said by the server", () => {
  test("ends the named turn the tab that sent announced, in the roster and in the conversation", () => {
    const sent = bothWays(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "turn-from-the-sender" }),
    );
    expect(sent.list.busy).toBe(true);
    expect(sent.detail.busyTurns).toEqual(["turn-from-the-sender"]);

    // The sender is gone; the server says the run ended, without a turn id of its own.
    const ended = bothWays(sent.list, event({ channelId: "a", busy: false }));
    expect(ended.list.busy).toBe(false);
    expect(ended.detail.busy).toBe(false);
    expect(ended.list.busyTurns).toEqual([]);
    expect(ended.detail.busyTurns).toEqual([]);
  });

  test("keeps this tab's own turn Working between two runs, then lets it go on its own end", () => {
    noteOwnBusy("a", true);
    const sent = applyBusyToChannel(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "this-tabs-turn" }),
    );
    expect(sent.busy).toBe(true);

    // A run of this turn ended; the server's word arrives while the turn still works.
    const serverEnd = event({ channelId: "a", busy: false });
    expect(withOwnTurnHeld(serverEnd)).toBeNull();
    const still = applyBusyToChannel(sent, serverEnd);
    expect(still.busy).toBe(true);
    expect(still.busyTurns).toEqual(["this-tabs-turn"]);

    // The turn ends here, and the tab says so itself.
    noteOwnBusy("a", false);
    const ownEnd = event({
      channelId: "a",
      busy: false,
      turnId: "this-tabs-turn",
    });
    expect(withOwnTurnHeld(ownEnd)).toEqual({ ...ownEnd, bareEnded: true });
    expect(applyBusyToChannel(sent, ownEnd).busy).toBe(false);
  });

  /*
   * The wire of a turn the provider refused, as it was read on the Mac: the tab names its turn, the
   * server says twice that a run started and twice that it ended, and the tab ends its turn. Nothing
   * reads the conversation again after a refusal, so what these events leave is what stays.
   */
  test("a refused turn leaves the conversation idle", () => {
    let row = channel("a");
    const hear = (said: Partial<ChannelActivityEvent>) => {
      const shown = withOwnTurnHeld(event({ channelId: "a", ...said }));
      if (shown) row = bothWays(row, shown).detail as typeof row;
    };
    noteOwnBusy("a", true);
    hear({ busy: true, turnId: "t" });
    hear({ busy: true });
    hear({ busy: true });
    hear({ busy: false });
    hear({ busy: false });
    expect(row.busy).toBe(true);
    noteOwnBusy("a", false);
    hear({ busy: false, turnId: "t" });
    expect(row.busyTurns).toEqual([]);
    expect(row.busy).toBe(false);

    // A run that starts after the held end is not ended by it.
    noteOwnBusy("a", true);
    hear({ busy: true, turnId: "u" });
    hear({ busy: false });
    hear({ busy: true });
    noteOwnBusy("a", false);
    hear({ busy: false, turnId: "u" });
    expect(row.busy).toBe(true);
    hear({ busy: false });
    expect(row.busy).toBe(false);
  });

  test("still takes what the conversation waits on from the server's end", () => {
    noteOwnBusy("a", true);
    const work = [
      { kind: "routine" as const, key: "routine-1" },
    ] as unknown as ChannelWork[];
    const sent = applyBusyToChannel(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "this-tabs-turn" }),
    );
    const shown = withOwnTurnHeld(
      event({
        channelId: "a",
        busy: false,
        work,
        workAt: "2026-11-30T12:00:00.000000Z",
      }),
    );
    if (!shown) throw new Error("the run's end was not shown");
    expect(Object.hasOwn(shown, "busy")).toBe(false);
    const next = applyBusyToChannel(sent, shown);
    expect(next.busy).toBe(true);
    expect(next.work).toEqual(work);
  });

  test("a bare start does not clear a named turn; only the end does", () => {
    const sent = bothWays(
      channel("a"),
      event({ channelId: "a", busy: true, turnId: "turn-a" }),
    );
    const bareOn = bothWays(sent.list, event({ channelId: "a", busy: true }));
    expect(bareOn.list.busy).toBe(true);
    expect(bareOn.list.busyTurns).toEqual(["turn-a"]);

    const ended = bothWays(bareOn.list, event({ channelId: "a", busy: false }));
    expect(ended.list.busy).toBe(false);
  });
});
