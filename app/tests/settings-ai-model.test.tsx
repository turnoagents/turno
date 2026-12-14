import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { AiSettingsPage } from "@/components/settings/ai-settings-page";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #572: the Accounts page never asks the desktop's installation intent about the AI.
 *
 * The row "AI model" used to read `~/Turno/.openbot-saved.json` through the desktop shell, so it
 * could say no provider existed beside six working accounts, and its Change button stopped the
 * stack. The personal edition's accounts are the truth: this page must not draw that row, must not
 * read the intent, and must never call `change_ai_connection`.
 */

let calls: string[];
const originalFetch = global.fetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});
beforeEach(() => {
  queryClient.clear();
  calls = [];
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      calls.push(command);
      if (command === "plugin:openbot-desktop|ai_connection")
        return { kind: "claude-plan", model: null, endpointHost: null };
      if (command === "plugin:openbot-desktop|change_ai_connection")
        return null;
      return null;
    },
    transformCallback: () => 0,
  };
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "me",
            email: "ana@turno.com.br",
            name: "Ana",
            role: "admin",
            onboarding: null,
          },
        });
      if (path === "/api/capabilities")
        return Response.json({
          edition: "personal",
          workspaceMode: "solo",
          desktop: true,
          authProviders: [],
        });
      if (path === "/api/me/model-accounts/providers")
        return Response.json({ providers: [] });
      if (path === "/api/me/model-accounts")
        return Response.json({ accounts: [], strategies: {} });
      if (path === "/api/models")
        return Response.json({
          provider: "openai",
          source: "install",
          exposure: "all",
          default: "gpt",
          models: [],
          choosable: false,
          usable: true,
        });
      if (path === "/api/setup")
        return Response.json({ checklist: { audience: "admin", rows: [] } });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AiSettingsPage />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

test("the personal Accounts page draws no AI model row and reads no installation intent", async () => {
  const view = draw();
  await view.findByText("Connected accounts");
  await waitFor(() =>
    expect(
      calls.filter((command) => command.endsWith("|ai_connection")),
    ).toEqual([]),
  );
  expect(view.queryByText("AI model")).toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
  expect(calls).not.toContain("plugin:openbot-desktop|change_ai_connection");
});

test("with an AI that can run, no row says the agents have no provider", async () => {
  const view = draw();
  await view.findByText("Connected accounts");
  expect(view.queryByText("Not chosen yet")).toBeNull();
  expect(view.queryByText(/don't have an AI provider/i)).toBeNull();
  expect(view.queryByText(/Choose the AI your agents use/i)).toBeNull();
});
