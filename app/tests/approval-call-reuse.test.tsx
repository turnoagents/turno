import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { requestForCall } from "@/lib/approvals";
import { forgetCallIdsForTests } from "@/lib/copilot/call-id-alias";
import { settleReactWork } from "./settle-react-work";

/*
 * A model can reuse a tool call id in a later run of the same conversation. The server then holds two
 * requests with one id: the old one, already answered, and the new one, waiting for the person. The
 * card must show the one waiting. Showing the first listed hid the new question, and the conversation
 * stopped at it with nothing said, found on the test stack: a second send_email after a Deny drew no
 * card until a reload.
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

const CALL = "call_1";

const answered = {
  id: "old-request",
  status: "completed",
  decision: "deny",
  createdAt: "2026-11-13T10:00:00Z",
  decidedAt: "2026-11-13T10:00:30Z",
  action: {
    botId: "assistente",
    toolRef: "mcp__qamail__send_email",
    effect: "write",
    scope: "qamail",
    threadId: "thread-1",
    runId: "run-1",
    toolCallId: CALL,
    actionDigest: "digest-old",
    args: { to: "teste@example.com", body: "oi" },
    target: null,
    policy: { behaviour: "ask", source: "rule", reason: "Sending asks first." },
  },
};

const waiting = {
  ...answered,
  id: "new-request",
  status: "pending",
  createdAt: "2026-11-13T10:05:00Z",
  decidedAt: null,
  action: {
    ...answered.action,
    runId: "run-2",
    actionDigest: "digest-new",
    args: { to: "outro@example.com", body: "olá" },
  },
};

function serving(requests: unknown[]) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests,
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

function draw(node: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}

test("the card shows the request waiting for the person, not the answered one listed first", async () => {
  serving([answered, waiting]);
  const view = draw(<InlineApproval toolCallId={CALL} fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(within(card).getAllByRole("radio").length).toBeGreaterThan(0);
});

test("the same card when the waiting request is listed first", async () => {
  serving([waiting, answered]);
  const view = draw(<InlineApproval toolCallId={CALL} fallback={null} />);
  await view.findByRole("region", { name: "Waiting for your approval" });
});

test("with no waiting request, the newest answered one is what the card has", () => {
  const older = { ...answered, id: "older", createdAt: "2026-11-13T09:00:00Z" };
  expect(requestForCall([answered, older], CALL)?.id).toBe("old-request");
  expect(requestForCall([older, answered], CALL)?.id).toBe("old-request");
  expect(requestForCall([answered, waiting], CALL)?.id).toBe("new-request");
  expect(requestForCall([waiting, answered], CALL)?.id).toBe("new-request");
  expect(requestForCall([answered], "other-call")).toBeUndefined();
});

for (const [choice, expected] of [
  ["Allow once", "allow_once"],
  ["Decline", "deny"],
] as const) {
  test(`a reloaded second call sends ${choice} to its own approval`, async () => {
    forgetCallIdsForTests();
    const decisions: { path: string; decision: string }[] = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/approvals")
        return Response.json({
          enabled: true,
          rules: [],
          teamRules: [],
          questions: [],
          requests: [answered, waiting],
        });
      if (path === "/api/approvals/new-request/decision") {
        const body = JSON.parse(String(init?.body)) as { decision: string };
        decisions.push({ path, decision: body.decision });
        return Response.json({ ok: true });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    }) as typeof fetch;
    const view = draw(
      <InlineApproval
        toolCallId="call_1~rrun-2"
        runId="run-2"
        fallback={null}
      />,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    const card = await view.findByRole("region", {
      name: "Waiting for your approval",
    });
    // Decline is one click; the yes rows are picked, then sent (#383 N10).
    if (choice !== "Decline")
      await user.click(within(card).getByRole("radio", { name: choice }));
    const button = within(card).getByRole("button", { name: choice });
    await user.click(button);
    await waitFor(() =>
      expect(decisions).toEqual([
        { path: "/api/approvals/new-request/decision", decision: expected },
      ]),
    );
  });
}
