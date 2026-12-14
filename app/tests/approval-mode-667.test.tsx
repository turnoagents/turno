import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ConversationApprovals } from "@/components/approvals/conversation-approvals";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * #667: the composer's mode panel speaks for the conversation's Bot.
 *
 * It used to read and write the person's general mode, so a click in one agent's conversation gave
 * Full access to every agent and said Auto after the agent had been set to Full. The panel now names
 * the Bot's own mode (`agent_modes`), falls back to the general one when the Bot has none, and
 * writes the Bot's choice. The third case is the honest label when there is no single Bot to name.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;

type Mode = "auto" | "manual" | "full";

const inbox = (mode: Mode, agentModes: Record<string, Mode> = {}) => ({
  enabled: mode === "manual",
  requests: [],
  rules: [],
  teamRules: [],
  preferences: {
    enabled: mode === "manual",
    autoReview: mode === "auto",
    hostCommands: "follow",
    mode,
    agentModes,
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

function draw(element: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {element}
    </QueryClientProvider>,
  );
}

/** One fetch handler for the file; every PATCH body is kept, so a test can prove what was written. */
function serve(options: { mode: Mode; agentModes?: Record<string, Mode> }) {
  const state = {
    mode: options.mode,
    agentModes: options.agentModes ?? {},
    patches: [] as unknown[],
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === "/api/approvals" && method === "GET")
      return Response.json(inbox(state.mode, state.agentModes));
    if (path === "/api/approvals/preferences" && method === "PATCH") {
      const body = JSON.parse(String(init?.body));
      state.patches.push(body);
      return Response.json(body);
    }
    if (path === "/api/me")
      return Response.json({
        user: {
          id: "person-1",
          email: "maya@example.com",
          name: "Maya",
          role: "admin",
          needsName: false,
          onboarding: { completed: true },
        },
      });
    return Response.json({});
  }) as typeof fetch;
  return state;
}

test("the panel shows the Bot's own mode over the general one, and writes the Bot's", async () => {
  const state = serve({ mode: "auto", agentModes: { pixel: "full" } });

  const view = draw(<ConversationApprovals agentId="pixel" />);

  const full = await view.findByRole("button", { name: /Full access/ });
  expect(full.getAttribute("aria-pressed")).toBe("true");
  expect(
    view.getByRole("button", { name: /Auto/ }).getAttribute("aria-pressed"),
  ).toBe("false");
  expect(view.getByText("Applies to this agent only.")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: /Manual/ }));
  await waitFor(() =>
    expect(state.patches).toEqual([{ botId: "pixel", mode: "manual" }]),
  );
});

test("with no choice for the Bot yet, the panel shows the general mode and still writes the Bot's", async () => {
  const state = serve({ mode: "manual" });

  const view = draw(<ConversationApprovals agentId="pixel" />);

  const manual = await view.findByRole("button", { name: /Manual/ });
  expect(manual.getAttribute("aria-pressed")).toBe("true");
  expect(view.getByText("Applies to this agent only.")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: /Auto/ }));
  await waitFor(() =>
    expect(state.patches).toEqual([{ botId: "pixel", mode: "auto" }]),
  );
});

test("without one Bot to name, the panel says the change is for every agent", async () => {
  const state = serve({ mode: "auto" });

  const view = draw(<ConversationApprovals />);

  await view.findByRole("button", { name: /Auto/ });
  expect(view.getByText("Applies to every agent.")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: /Manual/ }));
  await waitFor(() => expect(state.patches).toEqual([{ mode: "manual" }]));
});
