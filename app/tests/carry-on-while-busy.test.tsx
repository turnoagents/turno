import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { StillWorkingError } from "@/components/channels/composer/queue";
import { ConversationView } from "@/components/channels/conversation-view";
import { settleReactWork } from "./settle-react-work";

/*
 * CARRY ON, PRESSED WHILE THE BOT STILL HAS THE TURN, WAITS AND IS SENT ONCE (#2810, ported from
 * CopilotKit/OpenBot, MIT).
 *
 * Found on OpenBot Cloud: a turn said it had stopped, with Carry on, while the server carried it on.
 * Carry on sends a message as the person, and a message is refused while the Bot has the turn; the
 * refusal was dropped, so the press did nothing at all. Pressed then, it is parked as a message
 * typed then is, drawn as queued, and sent once the turn is over.
 */

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = (async () =>
    Response.json(
      { error: "Not found." },
      { status: 404 },
    )) as unknown as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const CARRY_ON = "Please carry on where you stopped.";
const STOPPED =
  "The Bot stopped before it finished. What it saved is shown here.";

test("Carry on pressed while the Bot has the turn is parked and sent once", async () => {
  const sent: string[] = [];
  let agentRunning = true;
  const onSubmit = async (draft: ComposerDraft) => {
    if (agentRunning) {
      setTimeout(() => {
        agentRunning = false;
      }, 100);
      throw new StillWorkingError();
    }
    sent.push(draft.text);
  };
  const view = render(
    <ConversationView
      carryOn={CARRY_ON}
      channelId="channel-1"
      messages={[]}
      onSubmit={onSubmit}
      pending
      queueWhileBusy
      stopped={STOPPED}
      threadId="thread-1"
    />,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(view.getByRole("button", { name: "Carry on" }));

  // The send was refused while the Bot had the turn: its words wait in the queue, drawn.
  await waitFor(() =>
    expect(
      view.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
  expect(sent).toEqual([]);

  // The turn is over: the parked Carry on goes, once.
  view.rerender(
    <ConversationView
      carryOn={CARRY_ON}
      channelId="channel-1"
      messages={[]}
      onSubmit={onSubmit}
      queueWhileBusy
      stopped={STOPPED}
      threadId="thread-1"
    />,
  );
  await waitFor(() => expect(sent).toEqual([CARRY_ON]), { timeout: 3_000 });
  expect(
    view.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();
});
