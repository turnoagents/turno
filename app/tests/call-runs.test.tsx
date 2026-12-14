import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import i18n from "@/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { requestForCall } from "@/lib/approvals";
import {
  noteRunStarted,
  noteToolCallStarted,
  runOfToolCall,
} from "@/lib/copilot/call-runs";
import { settleReactWork } from "./settle-react-work";

/*
 * Two runs of one conversation that both call send_email with the id call_1. The first was answered
 * (Deny). The second waits for the person. The card of the second run must be the one drawn, and the
 * first run's request must not stand in for it, nor the second's for the first.
 */

beforeAll(async () => {
  // The assertions are written in English; the product's default locale is pt-BR.
  await i18n.changeLanguage("en");
  GlobalRegistrator.register();
});
afterEach(cleanup);
afterAll(async () => {
  // The suite's ambient language has been English; leave it as it was.
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const CALL = "call_1";
const request = (
  id: string,
  runId: string,
  status: string,
  createdAt: string,
) => ({
  id,
  status,
  createdAt,
  decidedAt: status === "pending" ? null : createdAt,
  action: {
    botId: "assistente",
    toolRef: "mcp__qamail__send_email",
    effect: "write",
    scope: "qamail",
    threadId: "thread-1",
    runId,
    toolCallId: CALL,
    actionDigest: `digest-${id}`,
    // The card names the recipient, so the two runs are told apart by theirs.
    args: { to: `${id}@example.com`, body: id },
    target: null,
    policy: { behaviour: "ask", source: "rule", reason: "Sending asks first." },
  },
});

const answered = request("first", "run-1", "completed", "2026-11-13T10:00:00Z");
const waiting = request("second", "run-2", "pending", "2026-11-13T10:05:00Z");

function serving(requests: unknown[]) {
  global.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/api/approvals")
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

test("the second run's card is the one drawn, even when it is listed first", async () => {
  serving([waiting, answered]);
  const view = draw(
    <InlineApproval runId="run-2" toolCallId={CALL} fallback={null} />,
  );
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(card.textContent).toContain("second@example.com");
  expect(card.textContent).not.toContain("first@example.com");
});

test("the first run's answered request does not draw a card for the second run", async () => {
  serving([answered]);
  const view = draw(
    <InlineApproval runId="run-2" toolCallId={CALL} fallback={null} />,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
});

test("the request is chosen by run, and a request that names no run still counts", () => {
  const older = {
    ...answered,
    action: { ...answered.action, runId: undefined },
  };
  expect(requestForCall([answered, waiting], CALL, "run-2")?.id).toBe("second");
  expect(requestForCall([waiting, answered], CALL, "run-1")?.id).toBe("first");
  expect(requestForCall([older], CALL, "run-2")?.id).toBe("first");
  expect(requestForCall([answered], CALL)?.id).toBe("first");
});

test("a call made in a run is recorded against its message, and read back for that message", () => {
  noteRunStarted("run-1");
  noteToolCallStarted("assistant-1", CALL);
  noteRunStarted("run-2");
  noteToolCallStarted("assistant-2", CALL);
  expect(runOfToolCall("assistant-1", CALL)).toBe("run-1");
  expect(runOfToolCall("assistant-2", CALL)).toBe("run-2");
  expect(runOfToolCall("assistant-3", CALL)).toBeUndefined();
});
