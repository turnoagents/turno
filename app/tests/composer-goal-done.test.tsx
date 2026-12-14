import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConversationGoal } from "@/components/channels/composer/bar-extras";
import { settleReactWork } from "./settle-react-work";

/*
 * #132: a goal is the end state the conversation should reach, and it can be marked done. Done is a
 * state, not a deletion: the words stay, the chip shows it, and it can be reopened.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function serve() {
  const puts: unknown[] = [];
  let status: "open" | "done" = "open";
  let completedAt: string | null = null;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/goal") && init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      puts.push(body);
      status = body.status;
      completedAt = status === "done" ? "2026-11-16T12:00:00.000Z" : null;
      return Response.json({
        goal: body.goal,
        status,
        completedAt,
        completedBy: status === "done" ? "u1" : null,
      });
    }
    return Response.json({
      channel: {
        id: "c1",
        name: "c",
        agentIds: [],
        threadId: "t",
        active: true,
        lastMessageAt: null,
        goal: "Close the monthly report",
        goalStatus: status,
        goalCompletedAt: completedAt,
        goalCompletedBy: status === "done" ? "u1" : null,
        goalCompletedByName: status === "done" ? "Ana" : null,
      },
    });
  }) as typeof fetch;
  return puts;
}

test("the popover says it is in progress, marks it done with the words, and can reopen it", async () => {
  const puts = serve();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ConversationGoal channelId="c1" />
    </QueryClientProvider>,
  );
  const body = within(document.body);
  const user = userEvent.setup({ document: window.document });
  const chip = await body.findByLabelText("Close the monthly report");
  await user.click(chip);
  expect(await body.findByText("In progress")).toBeTruthy();
  await user.click(body.getByRole("button", { name: "Mark the goal as done" }));
  await body.findByLabelText("Close the monthly report (Done)");
  expect(puts[0]).toEqual({
    goal: "Close the monthly report",
    status: "done",
  });
  await user.click(body.getByLabelText("Close the monthly report (Done)"));
  expect(await body.findByText(/Done by Ana on/)).toBeTruthy();
  await user.click(body.getByRole("button", { name: "Reopen" }));
  await body.findByLabelText("Close the monthly report");
  expect(puts[1]).toEqual({
    goal: "Close the monthly report",
    status: "open",
  });
});
