import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import {
  EARLIER_SKELETON_DELAY_MS,
  shouldPrefetchEarlierServerPage,
  useEarlierLoadingSkeleton,
  usePreserveScrollOnPrepend,
  useTranscriptPages,
} from "../src/components/channels/transcript-pages";

if (typeof document === "undefined") {
  GlobalRegistrator.register();
}

afterEach(() => {
  cleanup();
});

const ROW_HEIGHT_PX = 80;

function MessageRow({
  id,
  onMount,
  onUnmount,
}: {
  id: string;
  onMount: (id: string) => void;
  onUnmount: (id: string) => void;
}) {
  useEffect(() => {
    onMount(id);
    return () => onUnmount(id);
  }, [id, onMount, onUnmount]);
  return <div data-message-id={id}>{id}</div>;
}

function TranscriptHarness({
  ids,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
  viewportRef,
  onMount,
  onUnmount,
  skeletonDelayMs = EARLIER_SKELETON_DELAY_MS,
}: {
  ids: readonly string[];
  hasEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  viewportRef: {
    current: {
      scrollTop: number;
      scrollHeight: number;
      clientHeight: number;
    } | null;
  };
  onMount: (id: string) => void;
  onUnmount: (id: string) => void;
  skeletonDelayMs?: number;
}) {
  const pages = useTranscriptPages(ids, false, {
    atBottom: false,
    busy: () => loadingEarlier,
  });
  const showSkeleton = useEarlierLoadingSkeleton(
    loadingEarlier,
    skeletonDelayMs,
  );
  const { captureScrollMetrics } = usePreserveScrollOnPrepend(
    viewportRef,
    ids[pages.from],
    ids,
    false,
  );

  // Sync simulated scrollHeight to the number of rendered items before layout effects.
  const renderedCount = ids.length - pages.from;
  if (viewportRef.current) {
    viewportRef.current.scrollHeight = renderedCount * ROW_HEIGHT_PX;
  }

  // Mirror chat-transcript.tsx: when a prepended page lands while near the top, draw it.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    if (pages.from > 0 && el.scrollTop < Math.max(800, el.clientHeight)) {
      pages.drawEarlier();
    }
  }, [pages, viewportRef]);

  return (
    <div>
      {showSkeleton ? (
        <div
          aria-hidden="true"
          data-slot="earlier-messages-skeleton"
          role="presentation"
        />
      ) : null}
      <button
        data-testid="simulate-scroll"
        onClick={() => {
          captureScrollMetrics();
          const el = viewportRef.current;
          if (!el) return;
          if (
            shouldPrefetchEarlierServerPage({
              hasEarlier,
              loadingEarlier,
              earlierError: false,
              from: pages.from,
              scrollTop: el.scrollTop,
              scrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight,
            })
          ) {
            onLoadEarlier();
          }
        }}
        type="button"
      >
        scroll
      </button>
      <div data-slot="earlier-region">
        {ids.slice(pages.from, pages.split).map((id) => (
          <MessageRow
            id={id}
            key={id}
            onMount={onMount}
            onUnmount={onUnmount}
          />
        ))}
      </div>
      <div data-slot="live-region">
        {ids.slice(pages.split).map((id) => (
          <MessageRow
            id={id}
            key={id}
            onMount={onMount}
            onUnmount={onUnmount}
          />
        ))}
      </div>
    </div>
  );
}

describe("earlier messages without flicker (#81)", () => {
  test("prefetches one viewport before the top, preserves exact 0 px position of first visible message, and never unmounts already-drawn messages", () => {
    const initialIds = Array.from({ length: 15 }, (_, i) => `msg-${i + 20}`);
    const prependedIds = Array.from({ length: 10 }, (_, i) => `msg-${i + 10}`);
    const mounted = new Set<string>();
    const unmounted: string[] = [];
    let prefetchCalls = 0;

    const viewport = {
      scrollTop: 500,
      scrollHeight: initialIds.length * ROW_HEIGHT_PX,
      clientHeight: 900,
    };
    const viewportRef = { current: viewport };

    const onMount = (id: string) => {
      mounted.add(id);
    };
    const onUnmount = (id: string) => {
      unmounted.push(id);
    };

    const view = render(
      <TranscriptHarness
        hasEarlier
        ids={initialIds}
        loadingEarlier={false}
        onLoadEarlier={() => {
          prefetchCalls += 1;
        }}
        onMount={onMount}
        onUnmount={onUnmount}
        viewportRef={viewportRef}
      />,
    );

    // Reader scrolls to 500 px from top (< 1 screen height of 900 px) — prefetches before hitting 0.
    act(() => {
      view.getByTestId("simulate-scroll").click();
    });
    expect(prefetchCalls).toBe(1);

    // First visible message offset relative to viewport top before prepend.
    const firstVisibleIndexBefore = 0; // msg-20 at document y = 0
    const firstVisibleTopBefore =
      firstVisibleIndexBefore * ROW_HEIGHT_PX - viewport.scrollTop;

    // Prepend 10 older messages (800 px added above).
    const nextIds = [...prependedIds, ...initialIds];
    view.rerender(
      <TranscriptHarness
        hasEarlier={false}
        ids={nextIds}
        loadingEarlier={false}
        onLoadEarlier={() => {
          prefetchCalls += 1;
        }}
        onMount={onMount}
        onUnmount={onUnmount}
        viewportRef={viewportRef}
      />,
    );

    // First previously visible message (msg-20) is now at index 10.
    const firstVisibleIndexAfter = nextIds.indexOf("msg-20");
    const firstVisibleTopAfter =
      firstVisibleIndexAfter * ROW_HEIGHT_PX - viewport.scrollTop;

    // Exact 0 px difference — no jump or animation.
    expect(firstVisibleTopAfter - firstVisibleTopBefore).toBe(0);
    expect(viewport.scrollTop).toBe(500 + prependedIds.length * ROW_HEIGHT_PX);

    // Zero already-drawn messages were unmounted during prepend.
    expect(unmounted).toEqual([]);
    for (const id of initialIds) {
      expect(mounted.has(id)).toBe(true);
    }
  });

  test("never renders the 'Loading earlier messages…' banner and shows the 1-line skeleton only after 400 ms", async () => {
    // Static check: text banner and unused pt-BR key were removed.
    const transcriptSource = readFileSync(
      resolve(
        import.meta.dir,
        "../src/components/channels/chat-transcript.tsx",
      ),
      "utf8",
    );
    expect(transcriptSource).not.toContain("Loading earlier messages…");
    const ptBrSource = readFileSync(
      resolve(import.meta.dir, "../src/i18n/locales/pt-BR.json"),
      "utf8",
    );
    expect(ptBrSource).not.toContain("Loading earlier messages…");

    const viewportRef = {
      current: { scrollTop: 0, scrollHeight: 800, clientHeight: 800 },
    };
    const noop = () => {};

    const view = render(
      <TranscriptHarness
        hasEarlier
        ids={["m1", "m2"]}
        loadingEarlier
        onLoadEarlier={noop}
        onMount={noop}
        onUnmount={noop}
        viewportRef={viewportRef}
      />,
    );

    // Immediately and at 200 ms (< 400 ms): no banner text and no skeleton yet.
    expect(view.container.textContent).not.toContain(
      "Loading earlier messages",
    );
    expect(
      view.container.querySelector('[data-slot="earlier-messages-skeleton"]'),
    ).toBeNull();

    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(
      view.container.querySelector('[data-slot="earlier-messages-skeleton"]'),
    ).toBeNull();

    // Past 400 ms: discrete 1-line skeleton appears.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(
      view.container.querySelector('[data-slot="earlier-messages-skeleton"]'),
    ).not.toBeNull();
    expect(view.container.textContent).not.toContain(
      "Loading earlier messages",
    );

    // When loading finishes, skeleton disappears immediately.
    view.rerender(
      <TranscriptHarness
        hasEarlier={false}
        ids={["m0", "m1", "m2"]}
        loadingEarlier={false}
        onLoadEarlier={noop}
        onMount={noop}
        onUnmount={noop}
        viewportRef={viewportRef}
      />,
    );
    expect(
      view.container.querySelector('[data-slot="earlier-messages-skeleton"]'),
    ).toBeNull();
  });
});
