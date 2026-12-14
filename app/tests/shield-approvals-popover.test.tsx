import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PermissionsLink } from "@/components/channels/composer/bar-extras";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * The shield on the message bar opens the conversation's approval mode, what was allowed in this
 * conversation (with the × that turns it off), and the way to every rule (#625). Without a
 * conversation it is still the mode, and the same link. The old ask-first switch, Auto-review and
 * the rules list left the panel; the full set lives in Settings › Approvals.
 */

const originalFetch = globalThis.fetch;
let grants: { id: string; threadId: string; [key: string]: unknown }[] = [];
const revoked: string[] = [];
const preferenceBodies: { mode?: "auto" | "manual" }[] = [];
let mode: "auto" | "manual" = "auto";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/approvals")
        return Response.json({
          enabled: mode === "manual",
          requests: [],
          rules: [],
          teamRules: [],
          conversationGrants: grants,
          preferences: {
            enabled: mode === "manual",
            autoReview: mode === "auto",
            hostCommands: "follow",
            mode,
          },
          team: {
            enforceAutoReview: false,
            customRulesEnabled: true,
            hostCommandsCap: "allow",
            actionKinds: {},
          },
          hostCommands: "follow",
          questions: [],
        });
      const off = url.pathname.match(
        /^\/api\/approvals\/conversation-grants\/([^/]+)$/,
      );
      if (off && init?.method === "DELETE") {
        const id = decodeURIComponent(off[1] ?? "");
        revoked.push(id);
        grants = grants.filter((grant) => grant.id !== id);
        return Response.json({ revoked: true });
      }
      if (url.pathname === "/api/approvals/preferences") {
        const body = JSON.parse(String(init?.body)) as {
          mode?: "auto" | "manual";
        };
        preferenceBodies.push(body);
        if (body.mode) mode = body.mode;
        return Response.json({ mode });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  grants = [];
  revoked.length = 0;
  preferenceBodies.length = 0;
  mode = "auto";
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const slackSend = {
  id: "grant-1",
  threadId: "thread-1",
  botId: "assistant",
  toolRef: "composio-slack/SLACK_SEND_MESSAGE",
  effect: "write",
  scope: "composio-slack",
  kind: "sending",
  createdAt: "2026-11-09T10:00:00.000Z",
};

function draw(approvals?: { threadId?: string; agentIds: readonly string[] }) {
  render(
    <QueryClientProvider client={queryClient}>
      <PermissionsLink approvals={approvals} />
    </QueryClientProvider>,
  );
  return userEvent.setup({ document: window.document });
}
const body = () => within(document.body);

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    body().getByRole("button", { name: "Permissions and approvals" }),
  );
  return within(await body().findByRole("dialog"));
}

test("the shield opens the mode, what is allowed here and the way to every rule", async () => {
  grants = [slackSend];
  const user = draw({ threadId: "thread-1", agentIds: ["assistant"] });
  const panel = await open(user);

  expect(
    (await panel.findByRole("button", { name: /^Auto/ })).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  expect(panel.getByRole("button", { name: /^Manual/ })).toBeTruthy();
  expect(await panel.findByText(/Send message on Slack/)).toBeTruthy();
  expect(panel.queryByRole("switch")).toBeNull();
  expect(panel.queryByText("Rules for every agent")).toBeNull();
  const link = panel.getByRole("link", { name: "View all rules" });
  expect(link.getAttribute("href")).toBe("/settings/approvals");
});

test("Turn off in the popover revokes the grant and the line goes away", async () => {
  grants = [slackSend];
  const user = draw({ threadId: "thread-1", agentIds: ["assistant"] });
  const panel = await open(user);

  await user.click(
    await panel.findByRole("button", {
      name: /Turn off: Send message on Slack/,
    }),
  );
  await waitFor(() => expect(revoked).toEqual(["grant-1"]));
  expect(await panel.findByText("Nothing allowed here yet.")).toBeTruthy();
});

test("choosing Manual sends mode, and a remount reads the saved mode", async () => {
  const user = draw({ threadId: "thread-1", agentIds: ["assistant"] });
  const panel = await open(user);
  await user.click(await panel.findByRole("button", { name: /^Manual/ }));
  await waitFor(() =>
    expect(preferenceBodies).toMatchObject([{ mode: "manual" }]),
  );

  cleanup();
  queryClient.clear();
  const again = draw({ threadId: "thread-1", agentIds: ["assistant"] });
  const after = await open(again);
  expect(
    (await after.findByRole("button", { name: /^Manual/ })).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  expect(
    after.getByRole("button", { name: /^Auto/ }).getAttribute("aria-pressed"),
  ).toBe("false");
});

test("without a conversation the panel has the mode and no allowances", async () => {
  const user = draw();
  const panel = await open(user);
  expect(await panel.findByRole("button", { name: /^Auto/ })).toBeTruthy();
  expect(panel.queryByText("Allowed in this conversation")).toBeNull();
  expect(panel.queryByRole("switch")).toBeNull();
  expect(panel.getByRole("link", { name: "View all rules" })).toBeTruthy();
});

test("a new conversation opens the same panel from the more menu row", async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <PermissionsLink bare approvals={{ agentIds: ["assistant"] }} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: window.document });
  const panel = await open(user);
  expect(await panel.findByRole("button", { name: /^Auto/ })).toBeTruthy();
  expect(panel.queryByText("Allowed in this conversation")).toBeNull();
  expect(panel.queryByText(/Gmail/i)).toBeNull();
});
