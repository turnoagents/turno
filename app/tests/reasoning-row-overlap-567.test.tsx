import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * #567: on a phone the reasoning row used to pull the answer up by 16 px while the phone gap is
 * 12 px, so the header sat over the answer's first line. The row keeps a normal phone gap now; the
 * desktop tuck stays from `md` up. The class is the layout decision, and it is what a phone with no
 * layout in happy-dom still has to get right.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const MESSAGES: Message[] = [
  { id: "u1", role: "user", content: "Check the report." },
  {
    id: "r1",
    role: "reasoning",
    content: "Reading the report\nComparing the numbers.",
  },
  { id: "a1", role: "assistant", content: "The report is ready." },
];

test("the work block keeps the answer in flow on a phone, with no negative phone margin", () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider enableInspector={false}>
        <ChatTranscript messages={MESSAGES} />
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
  const card = view.container.querySelector('[data-slot="work-block"]');
  const row = card?.closest('[data-slot="message-scroller-item"]');
  expect(row).not.toBeNull();
  const classes = (row?.className ?? "").split(/\s+/);
  expect(classes).not.toContain("-mb-4");
  expect(classes).toContain("max-md:mb-3");
  expect(classes).toContain("md:-mb-1");
});
