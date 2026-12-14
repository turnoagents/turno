// Ported from CopilotKit/OpenBot, #2668 (MIT).
/**
 * Settings → This computer measures memory every thirty seconds while it shows, as OpenBot Desktop's
 * Status window does, not every five. Each measure has Docker sample every container (`docker stats`,
 * a process each), and the page left open in Desktop, whose window never counts as hidden, kept that
 * going all day: 720 measures an hour.
 *
 * The real read, with the IPC Tauri injects into the Desktop window answering `status` as the
 * shell's `openbot-desktop` plugin does, and counting how often it is asked to measure.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  DESKTOP_MEMORY_EVERY_MS,
  type DesktopStatus,
  desktopStatusQueryOptions,
} from "@/lib/desktop/queries";
import { queryClock } from "./query-clock";

/** A Desktop with OpenBot's services and a dozen Bot computers running: what one measure samples. */
const STATUS = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [],
  containers: Array.from({ length: 12 }, (_, index) => ({
    name: `openbot-computer-${index}`,
    memoryBytes: 600_000_000,
  })),
  intelligenceStack: "local-abc",
  intelligenceContainers: [
    { name: "k3d-local-abc-server-0", memoryBytes: 1_200_000_000 },
  ],
  engine: "docker",
  root: "/Users/me/OpenBot",
  appPort: 3010,
  version: "0.3.2",
  build: "v0.3.2 (b214c97e)",
} as unknown as DesktopStatus;

let measures = 0;
let clock: ReturnType<typeof queryClock>;

async function shellInvoke(command: string) {
  if (command === "plugin:openbot-desktop|status") {
    measures++;
    return STATUS;
  }
  throw `command ${command} not found`;
}

function useStatus() {
  return useQuery(desktopStatusQueryOptions({ memory: true }));
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
afterEach(() => {
  cleanup();
  clock?.stop();
  focusManager.setFocused(undefined);
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

test("the page left open measures memory twice a minute, not twelve times", async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  clock = queryClock();
  // OpenBot Desktop's window: shown, and never hidden.
  focusManager.setFocused(true);
  measures = 0;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(() => useStatus(), { wrapper });
  await clock.pass(10);
  expect(measures).toBe(1);

  // An hour with the page open.
  await clock.pass(3_600_000);
  expect(measures).toBe(1 + 3_600_000 / DESKTOP_MEMORY_EVERY_MS);
}, 30_000);
