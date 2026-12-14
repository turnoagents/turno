import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  earlierFrom,
  openingFrom,
  SCROLLBACK_RELEASE_DELAY_MS,
  shouldDrawEarlier,
  shouldReleaseScrollback,
  useTranscriptPages,
} from "@/components/channels/transcript-pages";
import { settleReactWork } from "./settle-react-work";

/**
 * A conversation opens with only its newest rows drawn, and draws older ones above as the reader
 * scrolls up. Older rows go BEFORE the always-present `contents` block so that adding them moves the
 * scroller's first child, which is the scroller's own "rows were prepended, hold the reader's place"
 * path; rows that arrive live still land after it, where the scroller looks for a turn to anchor.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function user(id: string, text: string): Message {
  return { id, role: "user", content: text };
}

function assistant(id: string, text: string): Message {
  return { id, role: "assistant", content: text };
}

/* Alternating turns, ids m0…m(n-1), each with its own text. */
function conversation(count: number, prefix = "m"): Message[] {
  return Array.from({ length: count }, (_, index) =>
    index % 2 === 0
      ? user(`${prefix}${index}`, `${prefix} text ${index}`)
      : assistant(`${prefix}${index}`, `${prefix} text ${index}`),
  );
}

function startsHidden(element: Element): boolean {
  return /opacity:\s*0(?![.\d])/.test(element.getAttribute("style") ?? "");
}

function rows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("[data-message-id]")];
}

function content(container: HTMLElement): HTMLElement {
  return container.querySelector(
    '[data-slot="message-scroller-content"]',
  ) as HTMLElement;
}

function viewport(container: HTMLElement): HTMLElement {
  return container.querySelector(
    '[data-slot="message-scroller-viewport"]',
  ) as HTMLElement;
}

/*
 * happy-dom lays nothing out, so the reader's position is stated rather than measured: near the top
 * until a page is drawn above, then as far down as that page pushed them, which is what the
 * scroller's prepend path does in a browser.
 */
function scrollNearTop(container: HTMLElement) {
  const element = viewport(container);
  const opened = rows(container).length;
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => (rows(container).length > opened ? 3000 : 100),
  });
  fireEvent.scroll(element);
}

function childIndex(container: HTMLElement, element: Element): number {
  return [...content(container).children].indexOf(element);
}

function contentsBlock(container: HTMLElement): Element {
  return content(container).querySelector(":scope > .contents") as Element;
}

/*
 * THE TOP ROOM NEVER MOVES (#670, CEO 05/12 "os textos dão umas piscadas", task 81). The old "Loading
 * earlier messages…" pill needed 56 px of room, and putting it up and down moved every line. Task 81
 * swapped it for a 12 px skeleton bar at top-2 that fits inside the constant pt-6, so the padding is
 * the same while loading, between pages and with the whole conversation drawn, and the bar cannot sit
 * on the day separator.
 */
test("the top room stays the same while older messages load (#670, task 81)", () => {
  const today = new Date().toISOString();
  const messages = [user("u1", "Bom dia"), assistant("a1", "Pronto")];
  const loading = render(
    <ChatTranscript
      hasEarlier
      loadingEarlier
      messageTimes={{ u1: today, a1: today }}
      messages={messages}
      onLoadEarlier={() => {}}
      restoring={false}
      threadId="thread-loading"
    />,
  );
  expect(content(loading.container).className).toContain("pt-6");
  expect(loading.queryByText("Loading earlier messages…")).toBeNull();
  cleanup();

  const between = render(
    <ChatTranscript
      hasEarlier
      messageTimes={{ u1: today, a1: today }}
      messages={messages}
      onLoadEarlier={() => {}}
      restoring={false}
      threadId="thread-between"
    />,
  );
  expect(content(between.container).className).toContain("pt-6");
  cleanup();

  const whole = render(
    <ChatTranscript
      messageTimes={{ u1: today, a1: today }}
      messages={messages}
      restoring={false}
      threadId="thread-whole"
    />,
  );
  expect(content(whole.container).className).toContain("pt-6");
});

test("page arithmetic", () => {
  expect(openingFrom(50)).toBe(30);
  expect(openingFrom(12)).toBe(0);
  expect(earlierFrom(30)).toBe(10);
  expect(earlierFrom(10)).toBe(0);
});

test("an older page is drawn only near the top of a measured view", () => {
  expect(
    shouldDrawEarlier({ from: 30, scrollTop: 100, scrollHeight: 5000 }),
  ).toBe(true);
  expect(
    shouldDrawEarlier({ from: 0, scrollTop: 100, scrollHeight: 5000 }),
  ).toBe(false);
  expect(
    shouldDrawEarlier({ from: 30, scrollTop: 900, scrollHeight: 5000 }),
  ).toBe(false);
  expect(shouldDrawEarlier({ from: 30, scrollTop: 0, scrollHeight: 0 })).toBe(
    false,
  );
});

test("opens with only the newest page drawn", () => {
  const view = render(
    <ChatTranscript messages={conversation(50)} restoring={false} />,
  );

  const drawn = rows(view.container);
  expect(drawn.length).toBe(20);
  expect(drawn.at(-1)?.dataset.messageId).toBe("m49");
});

test("scrolling near the top draws the previous page above", () => {
  const view = render(
    <ChatTranscript messages={conversation(50)} restoring={false} />,
  );
  const before = view.container.querySelector('[data-message-id="m30"]');

  scrollNearTop(view.container);

  const drawn = rows(view.container);
  expect(drawn.length).toBe(40);
  expect(drawn[0]?.dataset.messageId).toBe("m10");
  expect(view.container.querySelector('[data-message-id="m30"]')).toBe(before);
  const block = contentsBlock(view.container);
  const older = drawn.filter(
    (row) => Number(row.dataset.messageId?.slice(1)) < 30,
  );
  expect(older.length).toBe(20);
  for (const row of older) {
    expect(childIndex(view.container, row)).toBeLessThan(
      childIndex(view.container, block),
    );
  }
});

test("older rows drawn later do not animate in", () => {
  const view = render(
    <ChatTranscript messages={conversation(50)} restoring={false} />,
  );

  scrollNearTop(view.container);

  for (let index = 10; index < 30; index++) {
    const row = view.container.querySelector(`[data-message-id="m${index}"]`);
    const arriving = row?.querySelector('[data-slot="message-arriving"]');
    expect(arriving).toBeTruthy();
    expect(startsHidden(arriving as Element)).toBe(false);
    expect(row?.classList.contains("history-arrive")).toBe(false);
  }
});

test("a row that arrives after older pages are drawn lands after the contents block", () => {
  const messages = conversation(50);
  const view = render(<ChatTranscript messages={messages} restoring={false} />);
  scrollNearTop(view.container);

  view.rerender(
    <ChatTranscript
      messages={[...messages, user("m50", "a new question")]}
      restoring={false}
    />,
  );

  const row = view.container.querySelector('[data-message-id="m50"]');
  const children = [...content(view.container).children];
  const spacer = children.findIndex((child) =>
    child.hasAttribute("data-message-scroller-spacer"),
  );
  expect(childIndex(view.container, row as Element)).toBeGreaterThan(
    childIndex(view.container, contentsBlock(view.container)),
  );
  expect(childIndex(view.container, row as Element)).toBe(spacer - 1);
});

test("switching channels draws the newest page again", () => {
  const view = render(
    <ChatTranscript messages={conversation(50)} restoring={false} />,
  );
  scrollNearTop(view.container);
  expect(rows(view.container).length).toBe(40);

  view.rerender(<ChatTranscript messages={[]} restoring />);
  view.rerender(
    <ChatTranscript messages={conversation(50, "n")} restoring={false} />,
  );

  const drawn = rows(view.container);
  expect(drawn.length).toBe(20);
  expect(drawn[0]?.dataset.messageId).toBe("n30");
});

test("a conversation shorter than a page draws everything with nothing before the contents block", () => {
  const view = render(
    <ChatTranscript messages={conversation(5)} restoring={false} />,
  );

  expect(rows(view.container).length).toBe(5);
  expect(content(view.container).children[0]).toBe(
    contentsBlock(view.container),
  );
});

/*
 * At the very top the browser has nothing to anchor against, so `scrollTop` stays 0 until the
 * scroller puts the reader back, which it does after the commit. Checking again inside that commit
 * read 0 every time and drew the whole history in one burst (and past ~50 pages, crashed React).
 */
test("one trigger at the very top draws one page, not the whole history", () => {
  const view = render(
    <ChatTranscript messages={conversation(100)} restoring={false} />,
  );
  const element = viewport(view.container);
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    value: 0,
    writable: true,
  });

  fireEvent.scroll(element);

  expect(rows(view.container).length).toBe(40);
});

/* A jump from the rail to a turn several pages up draws everything down to it, in one go. */
test("drawing down to a row draws every page from it", () => {
  const { result } = renderHook(({ ids }) => useTranscriptPages(ids, false), {
    initialProps: { ids: rowIds(100) },
  });
  expect(result.current.from).toBe(80);

  act(() => result.current.drawTo(33));
  expect(result.current.from).toBe(33);

  act(() => result.current.drawTo(50));
  expect(result.current.from).toBe(33);
});

function rowIds(count: number, prefix = "r"): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
}

/*
 * Rows can be added or removed above the boundary while a conversation is open: history recovered
 * from storage merges in a prefix, tool steps regroup. Held as indices, the boundary then sat on a
 * different row, and rows crossed it into the live region, where they remounted and replayed their
 * entrance. Held as rows, it stays where it was.
 */
test("rows added above keep the boundary and the first drawn row where they were", () => {
  const { result, rerender } = renderHook(
    ({ ids }) => useTranscriptPages(ids, false),
    { initialProps: { ids: rowIds(100) } },
  );
  expect(result.current).toMatchObject({ from: 80, split: 80 });

  rerender({ ids: [...rowIds(5, "recovered"), ...rowIds(100)] });
  expect(result.current).toMatchObject({ from: 85, split: 85 });

  act(() => result.current.drawEarlier());
  expect(result.current.from).toBe(65);

  rerender({ ids: rowIds(100).filter((id) => id !== "r3") });
  expect(result.current).toMatchObject({ from: 59, split: 79 });
});

/*
 * THE SCROLLER HOLDS THE READER'S PLACE ONLY WHEN ITS FIRST CHILD SURVIVES THE PREPEND (CEO, 05/12).
 * A day separator of the same day stayed first with the next page drawn under it, and the scroller
 * read the page as rows appended, jumping 4,600 px to the newest question. Each page drawn above is
 * led by an edge of its own, so the child that was first is still there, further down.
 */
test("a page drawn above keeps the previous first child, moved down", () => {
  const today = new Date().toISOString();
  const messages = conversation(80);
  const times = Object.fromEntries(messages.map((m) => [m.id, today]));
  const view = render(
    <ChatTranscript
      messageTimes={times}
      messages={messages}
      restoring={false}
    />,
  );
  const element = viewport(view.container);
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
  let top = 100;
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => top,
  });
  fireEvent.scroll(element);
  const first = content(view.container).children[0];
  expect(first?.hasAttribute("data-page-edge")).toBe(true);

  top = 100;
  fireEvent.scroll(element);
  const after = [...content(view.container).children];
  expect(after[0]?.hasAttribute("data-page-edge")).toBe(true);
  expect(after[0]).not.toBe(first);
  expect(after.indexOf(first as Element)).toBeGreaterThan(0);
  // Every message is still drawn once: an edge is not a row.
  expect(rows(view.container).length).toBe(60);
});

/*
 * SOLTAR AS PÁGINAS ANTIGAS AO VOLTAR AO FIM (#778, NousResearch/hermes-agent #165637, MIT). A reader
 * who scrolled back to the start and returned to the live bottom keeps every page mounted, and each
 * streaming flush then restyles the whole transcript. After a pause at the bottom the pages above the
 * opening one go, in one commit, without writing `scrollTop`; scrolling up again draws them back.
 */

/** A clock the test moves by hand: no real 1.5 s wait, and every timer is accounted for. */
function releaseClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    clock: {
      setTimeout(run: () => void, delayMs: number): number {
        const id = next++;
        timers.set(id, { at: now + delayMs, run });
        return id;
      },
      clearTimeout(id: number): void {
        timers.delete(id);
      },
    },
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        let due: [number, { at: number; run: () => void }] | undefined;
        for (const entry of timers) {
          if (entry[1].at <= end && (!due || entry[1].at < due[1].at))
            due = entry;
        }
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].run();
      }
      now = end;
    },
    pending() {
      return timers.size;
    },
  };
}

test("pages scrolled back through are released after the reader rests at the bottom", () => {
  const tick = releaseClock();
  const { result, rerender } = renderHook(
    ({ atBottom, busy }) =>
      useTranscriptPages(rowIds(100), false, {
        atBottom,
        busy: () => busy,
        clock: tick.clock,
      }),
    { initialProps: { atBottom: true, busy: false } },
  );
  expect(result.current).toMatchObject({ from: 80, split: 80 });
  act(() => result.current.drawEarlier());
  act(() => result.current.drawEarlier());
  expect(result.current.from).toBe(40);

  // Almost the pause: still held.
  act(() => tick.pass(SCROLLBACK_RELEASE_DELAY_MS - 1));
  expect(result.current.from).toBe(40);

  act(() => tick.pass(1));
  expect(result.current).toMatchObject({ from: 80, split: 80 });
  expect(result.current.edges).toEqual([]);

  // Scrolling up again draws the page before the opening one, at the same place.
  rerender({ atBottom: false, busy: false });
  act(() => result.current.drawEarlier());
  expect(result.current.from).toBe(60);
});

test("a busy moment is never interrupted: the release waits another delay", () => {
  const tick = releaseClock();
  const { result, rerender } = renderHook(
    ({ busy }) =>
      useTranscriptPages(rowIds(100), false, {
        atBottom: true,
        busy: () => busy,
        clock: tick.clock,
      }),
    { initialProps: { busy: true } },
  );
  act(() => result.current.drawEarlier());
  expect(result.current.from).toBe(60);

  act(() => tick.pass(SCROLLBACK_RELEASE_DELAY_MS));
  expect(result.current.from).toBe(60);
  expect(tick.pending()).toBe(1);

  rerender({ busy: false });
  act(() => tick.pass(SCROLLBACK_RELEASE_DELAY_MS));
  expect(result.current.from).toBe(80);
});

test("leaving the bottom before the pause keeps the pages", () => {
  const tick = releaseClock();
  const { result, rerender } = renderHook(
    ({ atBottom }) =>
      useTranscriptPages(rowIds(100), false, {
        atBottom,
        clock: tick.clock,
      }),
    { initialProps: { atBottom: true } },
  );
  act(() => result.current.drawEarlier());
  expect(result.current.from).toBe(60);

  // Up again: the timer goes with the rest position.
  rerender({ atBottom: false });
  act(() => tick.pass(SCROLLBACK_RELEASE_DELAY_MS * 2));
  expect(result.current.from).toBe(60);
  expect(tick.pending()).toBe(0);

  // Back at the bottom, resting: then it goes.
  rerender({ atBottom: true });
  act(() => tick.pass(SCROLLBACK_RELEASE_DELAY_MS));
  expect(result.current.from).toBe(80);
});

test("the release predicate names every blocker", () => {
  const open = { atBottom: true, from: 10, split: 30, busy: false };
  expect(shouldReleaseScrollback(open)).toBe(true);
  // A text selection pauses following, so the view is not "at the bottom" any more.
  expect(shouldReleaseScrollback({ ...open, atBottom: false })).toBe(false);
  // A restore in progress, a page on its way, or "Mostrar anteriores" pending.
  expect(shouldReleaseScrollback({ ...open, busy: true })).toBe(false);
  // Only the opening page is mounted: nothing to release.
  expect(shouldReleaseScrollback({ ...open, from: 30 })).toBe(false);
});

/* A boundary is held on a message, never on a day separator, which moves up when older rows of its day land. */
test("rows of the same day landing above do not draw a page at once", () => {
  const ids = ["day-1", ...rowIds(60)];
  const { result, rerender } = renderHook(
    ({ ids }) => useTranscriptPages(ids, false),
    { initialProps: { ids: ["day-1", ...rowIds(10)] } },
  );
  expect(result.current.from).toBe(0);
  rerender({ ids });
  act(() => result.current.drawEarlier());
  expect(result.current.from).toBe(0);
  // Older rows of the same day arrive above: the separator goes to their top, and the boundary
  // stays on the first message it held, instead of following the separator over all thirty.
  const landed = ["day-1", ...rowIds(30, "older"), ...rowIds(60)];
  rerender({ ids: landed });
  expect(result.current.from).toBe(landed.indexOf("r0"));
});
