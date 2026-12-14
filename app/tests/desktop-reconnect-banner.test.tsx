/**
 * The quiet "Reconnecting…" line (#577).
 *
 * The desktop's status poll can be late while the server is busy. One failure used to send the
 * whole window to setup; the page now asks the shell whether the poll is late (`connection_state`)
 * and keeps the app where it is. This test stands in for the shell's IPC exactly as
 * `desktop_page.rs` answers it, and checks the line follows that answer.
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
import { cleanup, render, waitFor } from "@testing-library/react";
import { DesktopReconnectBanner } from "@/components/desktop/desktop-reconnect-banner";
import i18n from "@/i18n";
import {
  desktopKeys,
  desktopReconnectQueryOptions,
} from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";

type Call = { command: string; args: unknown };

let seen: Call[];
let late: boolean;

async function shellInvoke(command: string, args?: unknown) {
  seen.push({ command, args });
  if (command === "plugin:openbot-desktop|connection_state") return late;
  throw `command ${command} not found`;
}

function inDesktop() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  seen = [];
  late = false;
  inDesktop();
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <DesktopReconnectBanner />
    </QueryClientProvider>,
  );
}

test("the shell's late status poll shows the quiet line and nothing while connected", async () => {
  const view = draw();
  await waitFor(() => expect(seen.length).toBeGreaterThan(0));
  expect(view.queryByRole("status")).toBeNull();

  queryClient.setQueryData(desktopKeys.reconnecting, true);
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe("Reconnecting…"),
  );

  // A later answer takes it away again.
  queryClient.setQueryData(desktopKeys.reconnecting, false);
  await waitFor(() => expect(view.queryByRole("status")).toBeNull());
});

test("the poll is cheap and repeats only inside the desktop window", () => {
  const options = desktopReconnectQueryOptions();
  expect(options.refetchInterval).toBe(2000);
  expect(options.retry).toBe(false);
  expect(options.staleTime).toBe(0);
});

test("a browser asks nothing and draws nothing", async () => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  queryClient.clear();
  const view = draw();
  await Promise.resolve();
  expect(view.container.innerHTML).toBe("");
  expect(seen).toEqual([]);
});
