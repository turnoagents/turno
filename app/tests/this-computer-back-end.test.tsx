/**
 * Settings → This computer: the Back end section. Only OpenBot Desktop has this page, and Desktop
 * runs the personal edition. Memory is kept there too, in the deployment's own tables (#547), so the
 * section says the back end keeps it; how much of the computer's memory it uses still shows.
 *
 * The IPC Tauri injects into the Desktop window is the stand-in, answering `status` as the shell's
 * `openbot-desktop` plugin does (desktop/src-tauri/src/desktop_page.rs); the page is the real one.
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
import { cleanup, render, within } from "@testing-library/react";
import { ThisComputerPage } from "@/components/settings/this-computer-page";
import type { DesktopStatus } from "@/lib/desktop/queries";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";

const PRODUCT = appConfig.brand.productName;

const STATUS: DesktopStatus = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [],
  containers: [],
  intelligenceStack: "local-abc",
  intelligenceContainers: [
    { name: "k3d-local-abc-server-0", memoryBytes: 1_200_000_000 },
  ],
  engine: "docker",
  root: `/Users/me/${PRODUCT}`,
  appPort: 3010,
  version: "0.3.2",
  build: "v0.3.2 (b214c97e)",
};

async function shellInvoke(command: string) {
  if (command === "plugin:openbot-desktop|status") return STATUS;
  if (command === "plugin:openbot-desktop|update_offer")
    return { version: null, current: "0.3.2", installing: null };
  throw `command ${command} not found`;
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

test("the Back end says what it keeps, memory included", async () => {
  const Page = ThisComputerPage;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Page />
    </QueryClientProvider>,
  );
  const heading = await view.findByRole("heading", { name: "Back end" });
  const section = heading.closest("section") as HTMLElement;
  expect(
    within(section).getByText(
      `Keeps your agents' conversations, skills and what they remember. ${PRODUCT} uses it while it runs.`,
    ),
  ).toBeTruthy();
  expect(
    await within(section).findByText("Conversations and learning"),
  ).toBeTruthy();
  expect(section.textContent).toMatch(
    /conversations, skills and what they remember/i,
  );
});
