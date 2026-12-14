/**
 * Settings → About and updates. Inside the desktop window the desktop answers (the stand-in IPC
 * below answers as desktop_page.rs does); in a browser the page only names the version and says who
 * updates, with no button.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { queryClient } from "@/query-client";
import { Route } from "@/routes/_authed/settings/about";

const calls: string[] = [];
/** The real one, so the 401 stub does not answer the next file's reads. */
const originalFetch = globalThis.fetch;
let offer: Record<string, unknown> = {
  version: null,
  current: "1.0.4",
  installing: null,
};
/** What the desktop answers about this build: the date on screen, commit and branch only copied. */
const status: Record<string, unknown> = {
  version: "1.1.0-beta.11",
  build: "Compilado em 2026-11-29 22:58 UTC",
  buildCommit: "5130299601234567890abcdef1234567890abcdef",
  buildBranch: "nexus/beta11",
  openbotRunning: false,
  openbotHeld: false,
  processes: [],
  containers: [],
  intelligenceStack: null,
  intelligenceContainers: [],
  engine: null,
  root: "",
  appPort: null,
  logFolder: null,
};
let copied = "";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
  // No server here: the signed-in person is asked and gets nothing back.
  globalThis.fetch = (async () =>
    new Response("{}", { status: 401 })) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  calls.length = 0;
  copied = "";
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

function inDesktop() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      calls.push(command.split("|")[1] ?? command);
      if (command.endsWith("|update_offer")) return offer;
      if (command.endsWith("|status")) return status;
      if (command.endsWith("|restart")) return null;
      throw `command ${command} not found`;
    },
    transformCallback: () => 0,
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
}

function page() {
  const Page = Route.options.component as ComponentType;
  return render(
    <QueryClientProvider client={queryClient}>
      <Page />
    </QueryClientProvider>,
  );
}

test("outside the desktop app it says the administrator updates, with no button", async () => {
  const view = page();
  expect(
    await view.findByText("Updates are made by the administrator."),
  ).toBeTruthy();
  expect(view.queryByRole("button")).toBeNull();
});

test("a channel build shows the version and date, and copies the commit and branch", async () => {
  inDesktop();
  const view = page();
  // #568: the date is the only build fact on the screen.
  expect(
    await view.findByText("Compilado em 2026-11-29 22:58 UTC"),
  ).toBeTruthy();
  const shown = view.container.textContent ?? "";
  expect(shown).not.toContain("513029960");
  expect(shown).not.toContain("nexus/beta11");
  // The commit and branch are one click away, for whoever reads a bug report.
  await userEvent.click(
    view.getByRole("button", { name: "Copy technical details" }),
  );
  expect(copied).toContain("5130299601234567890abcdef1234567890abcdef");
  expect(copied).toContain("nexus/beta11");
  expect(copied).toContain("1.1.0-beta.11");
});

test("up to date: says so and offers to look for an update; no update button", async () => {
  inDesktop();
  const view = page();
  expect(await view.findByText("You are up to date.")).toBeTruthy();
  expect(view.getByRole("button", { name: /Look for an update/ })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Update and restart" })).toBeNull();
});

test("a newer version offers Update and restart", async () => {
  inDesktop();
  offer = { version: "1.0.5", current: "1.0.4", installing: null };
  const view = page();
  expect(await view.findByText("Version 1.0.5 is available.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Update and restart" })).toBeTruthy();
});

test("downloading shows progress and no button; ready says it is restarting", async () => {
  inDesktop();
  offer = {
    version: "1.0.5",
    current: "1.0.4",
    installing: { downloaded: 40, total: 100, restarting: false },
  };
  const view = page();
  expect(await view.findByText("Downloading the update… 40%")).toBeTruthy();
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
    "40",
  );
  expect(view.queryByRole("button", { name: "Update and restart" })).toBeNull();
  cleanup();
  queryClient.clear();
  offer = {
    version: "1.0.5",
    current: "1.0.4",
    installing: { downloaded: 100, total: 100, restarting: true },
  };
  const ready = page();
  expect(await ready.findByText(/The update is ready\./)).toBeTruthy();
});

test("Restart asks first, and only restarts after confirming", async () => {
  inDesktop();
  offer = { version: null, current: "1.0.4", installing: null };
  const view = page();
  await view.findByText("You are up to date.");
  await userEvent.click(
    view.getAllByRole("button", { name: /^Restart / })[0] as HTMLElement,
  );
  expect(await view.findByText(/will be interrupted/)).toBeTruthy();
  expect(calls).not.toContain("restart");
  await userEvent.click(view.getByRole("button", { name: "Restart" }));
  await waitFor(() => expect(calls).toContain("restart"));
});

test("the update dot shows only in the desktop app with a newer version", async () => {
  const { UpdateDot } = await import("@/components/layout/update-dot");
  const dot = () => (
    <QueryClientProvider client={queryClient}>
      <UpdateDot />
    </QueryClientProvider>
  );
  const none = render(dot());
  expect(
    none.container.querySelector("[data-testid=settings-update-dot]"),
  ).toBeNull();
  none.unmount();
  inDesktop();
  offer = { version: "1.0.5", current: "1.0.4", installing: null };
  const waiting = render(dot());
  await waitFor(() =>
    expect(
      waiting.container.querySelector("[data-testid=settings-update-dot]"),
    ).not.toBeNull(),
  );
});
