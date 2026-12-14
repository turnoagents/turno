/**
 * Settings → General must not talk about CopilotKit's usage data any more (#303). The row that
 * lived here switched off data linked to a CopilotKit account, which the desktop no longer sends
 * and no longer has.
 *
 * These tests stand in for the IPC Tauri injects into the Desktop window, answering as the shell's
 * `openbot-desktop` plugin does, so the page is drawn as it would be inside Turno Desktop. The
 * General page and its rows are the real ones.
 */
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
import { cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { queryClient } from "@/query-client";
import { Route as GeneralRoute } from "@/routes/_authed/settings/profile";
import { settleReactWork } from "./settle-react-work";

let calls: string[];

async function shellInvoke(command: string) {
  calls.push(command);
  if (command === "plugin:openbot-desktop|usage_data")
    return { shared: true, offByEnvironment: false };
  throw `command ${command} not found`;
}

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  // The page's other rows read the server; none of them is under test here.
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function renderGeneral() {
  const Page = GeneralRoute.options.component as ComponentType;
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Page />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

test("General draws no usage data section and asks the desktop app nothing about it", async () => {
  const view = renderGeneral();
  await view.findByRole("heading", { name: "About you" });
  await settleReactWork();
  expect(view.queryByRole("heading", { name: "Privacy" })).toBeNull();
  expect(view.queryByRole("switch", { name: "Share usage data" })).toBeNull();
  expect(view.container.textContent).not.toMatch(/CopilotKit|usage data/i);
  expect(calls).not.toContain("plugin:openbot-desktop|usage_data");
});
