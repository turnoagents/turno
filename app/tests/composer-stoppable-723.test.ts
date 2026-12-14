import { describe, expect, test } from "bun:test";
import { composerStoppable } from "@/components/channels/channel-chat";

/**
 * #723: pressing Stop ends the button on this screen at once, whatever the provider is still doing.
 * The next turn (the component clears `stoppedByPerson` when one starts) offers Stop again.
 */
const running = {
  stoppedByPerson: false,
  shownRunError: null,
  agentRunning: true,
  replaying: false,
  runsInFlight: 0,
};

describe("composerStoppable", () => {
  test("a run going offers Stop", () => {
    expect(composerStoppable(running)).toBe(true);
  });

  test("a person who pressed Stop does not get the button back while the provider answers", () => {
    expect(composerStoppable({ ...running, stoppedByPerson: true })).toBe(
      false,
    );
  });

  test("the next turn offers Stop again", () => {
    expect(composerStoppable({ ...running, stoppedByPerson: false })).toBe(
      true,
    );
  });

  test("a cut-off turn, a replay and an idle screen do not offer Stop", () => {
    expect(composerStoppable({ ...running, shownRunError: "failed" })).toBe(
      false,
    );
    expect(composerStoppable({ ...running, agentRunning: false })).toBe(false);
    expect(
      composerStoppable({ ...running, agentRunning: false, replaying: true }),
    ).toBe(false);
  });

  test("a turn carried by the server or a run in flight still offers Stop", () => {
    expect(
      composerStoppable({
        ...running,
        agentRunning: false,
        carriedByServer: true,
      }),
    ).toBe(true);
    expect(
      composerStoppable({ ...running, agentRunning: false, runsInFlight: 1 }),
    ).toBe(true);
  });
});
