import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * A conversation in the sidebar says "Working" while its Bot works on it, where its time goes, and shows its time
 * again once the work is done.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function row(busy: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return render(
    <QueryClientProvider client={client}>
      <ChannelItemContent
        busy={busy}
        emphasis="agent"
        lastMessageAt="2m"
        name="Personal Assistant"
        participantIds={["bot-1"]}
        title="Plan the trip"
      />
    </QueryClientProvider>,
  );
}

test("a conversation whose agent is working says Working where its time goes", () => {
  const view = row(true);
  expect(view.getByText("Working")).toBeTruthy();
  expect(view.queryByText("2m")).toBeNull();
});

test("once the agent is done, the conversation shows its time again", () => {
  const view = row(false);
  expect(view.getByText("2m")).toBeTruthy();
  expect(view.queryByText("Working")).toBeNull();
});

/**
 * #133: the row's time is readable in both themes.
 *
 * It was drawn at `text-muted-foreground/70`, which axe measured at 2.8:1 on the light theme and
 * 3.99:1 on the dark one — below the 4.5:1 a 12px line needs. The fix is the solid token the row's
 * own preview already uses, measured at 5.6:1 on light, so the time still reads as the quiet line
 * it was.
 */
test("the conversation's time uses the solid muted colour, not a shade of it", () => {
  const view = row(false);
  const time = view.getByText("2m");
  expect(time.className).toContain("text-muted-foreground");
  // The slash was the defect: a 70% alpha that measured 2.8:1.
  expect(time.className).not.toContain("text-muted-foreground/70");
});

test("the pin stays a shade, because an icon is not measured by the contrast rule", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  const view = render(
    <QueryClientProvider client={client}>
      <ChannelItemContent
        busy={false}
        emphasis="agent"
        lastMessageAt="2m"
        name="Personal Assistant"
        participantIds={["bot-1"]}
        pinned
        title="Plan the trip"
      />
    </QueryClientProvider>,
  );
  const pin = view.container.querySelector(".text-muted-foreground\\/70");
  expect(pin).toBeTruthy();
});
