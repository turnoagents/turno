import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MobileDayAgenda } from "@/components/calendar/calendar-mobile";
import {
  clearDrafts,
  loadDraft,
  MAX_MEMORY_DRAFTS,
  memoryDraftCount,
  saveDraft,
} from "@/components/channels/composer/draft-store";
import {
  MAX_STASHED_FIRST_MESSAGES,
  stashedFirstMessageCount,
  stashFirstMessage,
  takeFirstMessage,
} from "@/components/channels/transcript-messages";
import {
  dataUriCacheSize,
  drawsOwnGround,
  MAX_DATA_URI_CACHE,
} from "@/components/marks/brand-mark";
import {
  LazyA2UIChart,
  LazyA2UIExplorer,
} from "@/lib/copilot/a2ui-charts-lazy";
import { explorerProps } from "@/lib/copilot/a2ui-explorer-schema";
import { selectOpenBotManualChunk } from "../vite.config";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
  clearDrafts();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

describe("90-performance-memoria-app: chunk splitting & lazy boundaries", () => {
  test("selectOpenBotManualChunk routes Recharts and React Flow to dedicated lazy chunks", () => {
    expect(
      selectOpenBotManualChunk(
        "/repo/node_modules/recharts/es6/chart/BarChart.js",
      ),
    ).toBe("charts-recharts");
    expect(
      selectOpenBotManualChunk(
        "/repo/node_modules/victory-vendor/lib-vendor/d3-scale/src/linear.js",
      ),
    ).toBe("charts-recharts");
    expect(
      selectOpenBotManualChunk("/repo/app/src/lib/copilot/a2ui-chart.tsx"),
    ).toBe("charts-recharts");
    expect(
      selectOpenBotManualChunk("/repo/app/src/lib/copilot/a2ui-explorer.tsx"),
    ).toBe("charts-recharts");
    // The Zod schema and lazy wrappers stay out of charts-recharts so the catalog doesn't pull Recharts in.
    expect(
      selectOpenBotManualChunk(
        "/repo/app/src/lib/copilot/a2ui-explorer-schema.ts",
      ),
    ).toBeUndefined();
    expect(
      selectOpenBotManualChunk(
        "/repo/app/src/lib/copilot/a2ui-charts-lazy.tsx",
      ),
    ).toBeUndefined();

    expect(
      selectOpenBotManualChunk(
        "/repo/node_modules/@xyflow/react/dist/esm/index.js",
      ),
    ).toBe("boards-flow");
    expect(
      selectOpenBotManualChunk(
        "/repo/app/src/components/boards/board-canvas.tsx",
      ),
    ).toBe("boards-flow");
    expect(
      selectOpenBotManualChunk(
        "/repo/app/src/components/routines/routine-flow-view.tsx",
      ),
    ).toBe("boards-flow");
  });

  test("explorerProps schema validates without importing Recharts", () => {
    const parsed = explorerProps.safeParse({
      title: "Break-even",
      controls: [
        {
          id: "price",
          label: "Price",
          type: "slider",
          defaultValue: 50,
          min: 10,
          max: 100,
        },
      ],
      outputs: [{ id: "rev", label: "Revenue", formula: "price * 10" }],
    });
    expect(parsed.success).toBe(true);
  });

  test("LazyA2UIChart and LazyA2UIExplorer resolve and render without regressions", async () => {
    const view = render(
      <div>
        <LazyA2UIChart
          chartType="bar"
          data={[{ label: "Jan", value: 42 }]}
          series={[{ key: "value", label: "Sales" }]}
          title="Monthly sales"
          xKey="label"
        />
        <LazyA2UIExplorer
          controls={[
            {
              id: "x",
              label: "Units",
              type: "slider",
              defaultValue: 5,
              min: 1,
              max: 10,
            },
          ]}
          outputs={[{ id: "total", label: "Total", formula: "x * 10" }]}
          title="Quick calculator"
        />
      </div>,
    );

    await waitFor(() => {
      expect(view.getAllByText("Monthly sales").length).toBeGreaterThan(0);
      expect(view.getByText("Quick calculator")).toBeTruthy();
    });
  });
});

describe("90-performance-memoria-app: bounded module-level caches", () => {
  test("draft-store caps in-memory LRU cache while preserving localStorage persistence", () => {
    for (let i = 0; i < MAX_MEMORY_DRAFTS + 150; i += 1) {
      saveDraft(`chan-${i}`, [{ type: "text", text: `draft ${i}` }]);
    }
    expect(memoryDraftCount()).toBe(MAX_MEMORY_DRAFTS);

    // The newest draft is in memory; the oldest evicted from memory still reloads from localStorage.
    expect(loadDraft(`chan-${MAX_MEMORY_DRAFTS + 149}`)).toEqual([
      { type: "text", text: `draft ${MAX_MEMORY_DRAFTS + 149}` },
    ]);
    expect(loadDraft("chan-0")).toEqual([{ type: "text", text: "draft 0" }]);
    // Reloading chan-0 promoted it back into the bounded LRU cache without exceeding the cap.
    expect(memoryDraftCount()).toBe(MAX_MEMORY_DRAFTS);
  });

  test("transcript-messages caps stashed first messages at MAX_STASHED_FIRST_MESSAGES", () => {
    for (let i = 0; i < MAX_STASHED_FIRST_MESSAGES + 40; i += 1) {
      stashFirstMessage(`new-chan-${i}`, `hello ${i}`);
    }
    expect(stashedFirstMessageCount()).toBe(MAX_STASHED_FIRST_MESSAGES);
    // Oldest abandoned entry was evicted; newest entry is preserved.
    expect(takeFirstMessage("new-chan-0")).toBeNull();
    expect(
      takeFirstMessage(`new-chan-${MAX_STASHED_FIRST_MESSAGES + 39}`)?.text,
    ).toBe(`hello ${MAX_STASHED_FIRST_MESSAGES + 39}`);
    // Clean up remaining stashed entries.
    for (let i = 0; i < MAX_STASHED_FIRST_MESSAGES + 40; i += 1) {
      takeFirstMessage(`new-chan-${i}`);
    }
    expect(stashedFirstMessageCount()).toBe(0);
  });

  test("brand-mark caps data-URI ground cache at MAX_DATA_URI_CACHE", () => {
    for (let i = 0; i < MAX_DATA_URI_CACHE + 120; i += 1) {
      drawsOwnGround(
        `data:image/svg+xml,<svg viewBox="0 0 100 100" data-i="${i}"><path d="M50 0"/></svg>`,
      );
    }
    expect(dataUriCacheSize().ground).toBeLessThanOrEqual(MAX_DATA_URI_CACHE);
  });
});

describe("90-performance-memoria-app: visibility-aware background timers", () => {
  test("MobileDayAgenda pauses its 60s clock interval while document.hidden is true", async () => {
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const trackedIds = new Set<ReturnType<typeof setInterval>>();
    let createdIntervals = 0;

    globalThis.setInterval = ((
      fn: Parameters<typeof setInterval>[0],
      ms?: Parameters<typeof setInterval>[1],
      ...rest: unknown[]
    ) => {
      const id = (
        originalSetInterval as unknown as (
          ...a: unknown[]
        ) => ReturnType<typeof setInterval>
      )(fn, ms, ...rest);
      if (ms === 60_000) {
        trackedIds.add(id);
        createdIntervals += 1;
      }
      return id;
    }) as typeof setInterval;
    globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
      trackedIds.delete(id);
      originalClearInterval(id);
    }) as typeof clearInterval;

    const originalHidden = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "hidden",
    );
    let hidden = true;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });

    try {
      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const today = new Date();
      const root = createRootRoute({
        component: () => (
          <MobileDayAgenda
            anchor={today}
            days={[today]}
            items={[]}
            onSelectDay={() => undefined}
            onToday={() => undefined}
          />
        ),
      });
      const bots = createRoute({
        getParentRoute: () => root,
        path: "/bots",
        component: () => <p>Bots</p>,
      });
      const router = createRouter({
        routeTree: root.addChildren([bots]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });

      const view = render(
        <QueryClientProvider client={qc}>
          <RouterProvider router={router as never} />
        </QueryClientProvider>,
      );

      await view.findByTestId("calendar-mobile-agenda");

      // Mounted while hidden: zero 60s clock interval created.
      expect(createdIntervals).toBe(0);
      expect(trackedIds.size).toBe(0);

      // Tab becomes visible: 60s clock interval starts.
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(createdIntervals).toBe(1);
      expect(trackedIds.size).toBe(1);

      // Tab hides again: 60s clock interval stops cleanly.
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(trackedIds.size).toBe(0);
    } finally {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      if (originalHidden) {
        Object.defineProperty(Document.prototype, "hidden", originalHidden);
      } else {
        delete (document as unknown as { hidden?: boolean }).hidden;
      }
    }
  });
});
