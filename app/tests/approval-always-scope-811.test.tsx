import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type * as React from "react";
import { BotNeedsYou } from "@/components/needs-you/board";
import i18n from "@/i18n";
import { alwaysAllowedLabel, alwaysAllowLabel } from "@/lib/approvals/standing";
import { settleReactWork } from "./settle-react-work";

/**
 * #811 — App acceptance test:
 * "Always allow" clearly states the real Bot-wide scope ("Always allow for {{bot}}",
 * description "in any conversation; other agents still ask", fallback "for this agent"),
 * and another Bot's approval row still asks.
 */

const originalFetch = globalThis.fetch;

const lunaRequest = {
  id: "req-luna-811",
  status: "pending",
  createdAt: "2026-12-11T10:00:00.000Z",
  action: {
    botId: "bot-luna",
    toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
    effect: "write",
    scope: "team@example.com",
    threadId: "thread-1",
    toolCallId: "call-luna-811",
    args: { recipient_email: "team@example.com", subject: "Hi", body: "Hi" },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
    },
  },
};

const anonRequest = {
  id: "req-anon-811",
  status: "pending",
  createdAt: "2026-12-11T10:01:00.000Z",
  action: {
    botId: "bot-unknown",
    toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
    effect: "write",
    scope: "team@example.com",
    threadId: "thread-2",
    toolCallId: "call-anon-811",
    args: { recipient_email: "team@example.com", subject: "Hi", body: "Hi" },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
    },
  },
};

const atlasRequest = {
  id: "req-atlas-811",
  status: "pending",
  createdAt: "2026-12-11T10:02:00.000Z",
  action: {
    botId: "bot-atlas",
    toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
    effect: "write",
    scope: "team@example.com",
    threadId: "thread-3",
    toolCallId: "call-atlas-811",
    args: { recipient_email: "team@example.com", subject: "Hi", body: "Hi" },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
    },
  },
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/approvals") {
        return Response.json({
          enabled: true,
          requests: [lunaRequest, anonRequest, atlasRequest],
          rules: [],
          teamRules: [],
          questions: [],
        });
      }
      if (url.pathname === "/api/proactive/suggestions") {
        return Response.json({ suggestions: [] });
      }
      if (url.pathname === "/api/tasks") return Response.json({ tasks: [] });
      if (url.pathname.startsWith("/api/channels")) {
        return Response.json({ channels: [], nextCursor: null });
      }
      return Response.json({
        agents: [
          { id: "bot-luna", name: "Luna" },
          { id: "bot-atlas", name: "Atlas" },
        ],
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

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

test("alwaysAllowLabel and alwaysAllowedLabel name the Bot or fall back to this agent", () => {
  const t = (key: string, opts?: Record<string, string>) =>
    opts?.bot ? key.replace("{{bot}}", opts.bot) : key;

  expect(alwaysAllowLabel("Luna", t)).toBe("Always allow for Luna");
  expect(alwaysAllowLabel(undefined, t)).toBe("Always allow for this agent");
  expect(alwaysAllowLabel("", t)).toBe("Always allow for this agent");
  expect(alwaysAllowedLabel("Luna", t)).toBe("Always allowed for Luna");
  expect(alwaysAllowedLabel(undefined, t)).toBe(
    "Always allowed for this agent",
  );
});

test("BotNeedsYou menu renders Bot-scoped Always allow label, fallback for unknown Bot, and another Bot still asks", async () => {
  const lunaView = draw(<BotNeedsYou agentId="bot-luna" />);
  expect(await lunaView.findByText("Send email · Gmail")).toBeTruthy();
  await lunaView.getByRole("button", { name: "More for Send email" }).click();
  const lunaAlways = await lunaView.findByText("Always allow for Luna");
  expect(lunaAlways).toBeTruthy();
  expect(
    lunaAlways
      .closest('[data-slot="dropdown-menu-item"]')
      ?.getAttribute("title"),
  ).toBe("in any conversation; other agents still ask");
  cleanup();

  // Without a known Bot name, falls back to "for this agent".
  const anonView = draw(<BotNeedsYou agentId="bot-unknown" />);
  expect(await anonView.findByText("Send email · Gmail")).toBeTruthy();
  await anonView.getByRole("button", { name: "More for Send email" }).click();
  expect(await anonView.findByText("Always allow for this agent")).toBeTruthy();
  cleanup();

  // Another Bot still asks with its own Bot name.
  const atlasView = draw(<BotNeedsYou agentId="bot-atlas" />);
  expect(await atlasView.findByText("Send email · Gmail")).toBeTruthy();
  await atlasView.getByRole("button", { name: "More for Send email" }).click();
  expect(await atlasView.findByText("Always allow for Atlas")).toBeTruthy();
});
