import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/**
 * How many rows a conversation opens with, and how many more are drawn each time the reader nears
 * the top. Twenty fills a tall screen with margin, so the reader never sees the edge of what is
 * drawn on open; the rest of a long history costs nothing until somebody scrolls up to it.
 */
export const PAGE_ROWS = 20;

/** How close to the top, in pixels, the reader gets before the previous page is drawn above. */
export const LOAD_MARGIN_PX = 800;

/** Delay before showing the subtle 1-line skeleton while fetching earlier messages (#81). */
export const EARLIER_SKELETON_DELAY_MS = 400;

/**
 * How long the reader must rest at the live bottom before the pages scrolled back through are
 * released (NousResearch/hermes-agent #165637, MIT). A pause, not a passing touch: coming back down
 * through the bottom on the way up again keeps the pages.
 */
export const SCROLLBACK_RELEASE_DELAY_MS = 1_500;

/**
 * Whether the pages drawn above the opening one can go. Only at the live bottom, only when more than
 * the opening page is mounted, and only when nothing the reader is doing depends on those rows:
 * a text selection, a restore in progress, a page on its way, or "Mostrar anteriores" pending.
 */
export function shouldReleaseScrollback(view: {
  atBottom: boolean;
  from: number;
  split: number;
  busy: boolean;
}): boolean {
  return view.atBottom && view.from < view.split && !view.busy;
}

type ReleaseClock = {
  setTimeout: (run: () => void, delayMs: number) => number;
  clearTimeout: (id: number) => void;
};

export type TranscriptPagesOptions = {
  /** Whether the reader is resting at the live bottom (`follow-intent`). */
  atBottom?: boolean;
  /**
   * Something else owns the rows or the reader's place: a restore, a page being read, a pending
   * "Mostrar anteriores", or a text selection. Asked again after each delay; never a reason to give
   * up on a reader who is still resting at the bottom.
   */
  busy?: () => boolean;
  /** How long the reader must rest before the release. Shortened only in tests. */
  releaseDelayMs?: number;
  /** The timers to use. The page's own; tests hand in a clock they move by hand. */
  clock?: ReleaseClock;
};

/** The index of the first row drawn when a conversation of `count` rows opens. */
export function openingFrom(count: number): number {
  return Math.max(0, count - PAGE_ROWS);
}

/** The index of the first row drawn once the page before `from` is added. */
export function earlierFrom(from: number): number {
  return Math.max(0, from - PAGE_ROWS);
}

/**
 * Whether the reader is near enough the top to draw the page before. An unmeasured viewport
 * (`scrollHeight` 0: nothing laid out yet) decides nothing.
 */
export function shouldDrawEarlier(view: {
  from: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight?: number;
}): boolean {
  const margin = Math.max(LOAD_MARGIN_PX, view.clientHeight ?? 0);
  return view.from > 0 && view.scrollHeight > 0 && view.scrollTop < margin;
}

/**
 * Whether the next older server page should be prefetched in the background before the reader
 * reaches the top (at least one full viewport height or `LOAD_MARGIN_PX` away).
 */
export function shouldPrefetchEarlierServerPage(view: {
  hasEarlier: boolean;
  loadingEarlier: boolean;
  earlierError: boolean;
  from: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean {
  if (!view.hasEarlier || view.loadingEarlier || view.earlierError) {
    return false;
  }
  if (view.scrollHeight <= 0) return false;
  const margin = Math.max(LOAD_MARGIN_PX, view.clientHeight);
  return view.from <= PAGE_ROWS && view.scrollTop <= margin;
}

/**
 * Shows a subtle loading skeleton only if fetching earlier messages takes longer than `delayMs`
 * (default 400 ms), avoiding any flash on fast background prefetches.
 */
export function useEarlierLoadingSkeleton(
  loadingEarlier: boolean,
  delayMs = EARLIER_SKELETON_DELAY_MS,
): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!loadingEarlier) {
      setVisible(false);
      return;
    }
    const timer = globalThis.setTimeout(() => {
      setVisible(true);
    }, delayMs);
    return () => globalThis.clearTimeout(timer);
  }, [loadingEarlier, delayMs]);
  return visible;
}

/**
 * Preserves the reader's exact distance from the bottom in the same frame (`useLayoutEffect`,
 * without animation) when older messages are prepended above the first currently rendered item.
 */
export function usePreserveScrollOnPrepend(
  viewportRef: { current: { scrollTop: number; scrollHeight: number } | null },
  firstRenderedId: string | undefined,
  itemIds: readonly string[],
  restoring: boolean,
): { captureScrollMetrics: () => void } {
  const metricsRef = useRef<{
    firstRenderedId: string | undefined;
    scrollTop: number;
    scrollHeight: number;
    distanceFromBottom: number;
  }>({
    firstRenderedId,
    scrollTop: 0,
    scrollHeight: 0,
    distanceFromBottom: 0,
  });

  const captureScrollMetrics = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    metricsRef.current = {
      firstRenderedId,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      distanceFromBottom: el.scrollHeight - el.scrollTop,
    };
  }, [firstRenderedId, viewportRef]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const prev = metricsRef.current;
    if (
      !restoring &&
      prev.firstRenderedId !== undefined &&
      prev.firstRenderedId !== firstRenderedId &&
      prev.scrollHeight > 0 &&
      el.scrollHeight > prev.scrollHeight &&
      itemIds.includes(prev.firstRenderedId)
    ) {
      el.scrollTop = Math.max(0, el.scrollHeight - prev.distanceFromBottom);
    }
    metricsRef.current = {
      firstRenderedId,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      distanceFromBottom: el.scrollHeight - el.scrollTop,
    };
  }, [firstRenderedId, itemIds, restoring, viewportRef]);

  return { captureScrollMetrics };
}

/**
 * Which rows are drawn: `items.slice(from)`. `split` is where drawing started when the conversation
 * opened, fixed for as long as it stays open; rows before it were added later, above, and render in
 * a region of their own (see the `contents` block in `chat-transcript.tsx`).
 *
 * BOTH ARE HELD AS ROWS, NOT INDICES. Rows are added and removed above them while a conversation is
 * open — history recovered from storage merges in a prefix, tool steps regroup — and an index then
 * named a different row: rows crossed the boundary into the live region under another parent, where
 * they remounted, replayed their entrance and re-typed from nothing, and landed mid-list where the
 * scroller reads a new turn. A row that has gone keeps the index it last had.
 *
 * Forgotten while restoring, the same way the opening stagger is, so a conversation opened again
 * (or another channel) starts from its newest page.
 */
export function useTranscriptPages(
  ids: readonly string[],
  restoring: boolean,
  options: TranscriptPagesOptions = {},
): {
  from: number;
  split: number;
  /** Where each drawn page began, newest first: see `PageEdge`. */
  edges: readonly PageEdge[];
  drawEarlier: () => void;
  drawTo: (index: number) => void;
} {
  /* One object per opening, so a page drawn for an earlier opening is recognisably not this one's. */
  const openingRef = useRef<{ split: Mark } | null>(null);
  const [earlier, setEarlier] = useState<{
    opening: { split: Mark };
    from: Mark;
    /* Every page drawn above in this opening, oldest first. */
    pages: readonly Mark[];
  } | null>(null);

  if (restoring) {
    openingRef.current = null;
  } else if (openingRef.current === null) {
    openingRef.current = { split: markAt(ids, openingFrom(ids.length)) };
  }
  const opening = openingRef.current;
  const split = opening === null ? 0 : place(ids, opening.split);
  const ours = earlier !== null && earlier.opening === opening;
  const from = ours ? Math.min(place(ids, earlier.from), split) : split;
  const edges: PageEdge[] = ours
    ? earlier.pages
        .map((mark, page) => ({
          key: `page-edge-${page}`,
          index: Math.min(Math.max(place(ids, mark), from), split),
        }))
        .reverse()
    : [];

  const stateRef = useRef({ ids, from, split });
  stateRef.current = { ids, from, split };
  /*
   * RELEASE THE PAGES SCROLLED BACK THROUGH ONCE THE READER RESTS AT THE LIVE BOTTOM (#778,
   * NousResearch/hermes-agent #165637, MIT). Back at the bottom every mounted row still pays for
   * each streaming flush: 190 turns kept mounted turned a 59 fps chat into 23 fps after a read back
   * to the start. Dropping to the opening page is one commit, at the top, while the scroller is
   * pinned at the bottom: nothing here writes `scrollTop`, and the scroller stays the owner of the
   * reader's place. A busy moment waits another delay rather than giving up, so a selection, a
   * restore or a page in flight never interrupts the release and rebases a stale shrink.
   */
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const atBottom = options.atBottom === true;
  const releaseDelayMs = options.releaseDelayMs ?? SCROLLBACK_RELEASE_DELAY_MS;
  const clock = options.clock;

  useEffect(() => {
    if (restoring || !atBottom || from >= split) return;
    let cancelled = false;
    let timer: number | undefined;
    const setTimer =
      clock?.setTimeout ??
      ((run: () => void, delayMs: number) => window.setTimeout(run, delayMs));
    const clearTimer =
      clock?.clearTimeout ?? ((id: number) => window.clearTimeout(id));
    const attempt = () => {
      if (cancelled) return;
      const current = stateRef.current;
      const now = optionsRef.current;
      if (now.atBottom !== true || current.from >= current.split) return;
      if (now.busy?.() === true) {
        timer = setTimer(attempt, releaseDelayMs);
        return;
      }
      // Back to the opening page: the rows above it were only being read.
      setEarlier(null);
    };
    timer = setTimer(attempt, releaseDelayMs);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimer(timer);
    };
  }, [atBottom, clock, from, releaseDelayMs, restoring, split]);

  const drawFrom = useCallback((index: number) => {
    const current = openingRef.current;
    const { ids: now, from: drawn } = stateRef.current;
    if (current === null || index >= drawn) return;
    const mark = markAt(now, Math.max(0, index));
    setEarlier((previous) => ({
      opening: current,
      from: mark,
      pages: [
        ...(previous !== null && previous.opening === current
          ? previous.pages
          : []),
        mark,
      ],
    }));
  }, []);
  const drawEarlier = useCallback(
    () => drawFrom(earlierFrom(stateRef.current.from)),
    [drawFrom],
  );

  /* `drawTo`: every page down to the row at `index`, for a jump to a turn not drawn yet. */
  return { from, split, edges, drawEarlier, drawTo: drawFrom };
}

/**
 * AN EMPTY ELEMENT AT THE TOP OF EACH PAGE DRAWN ABOVE, SO THE SCROLLER SEES THE PREPEND (CEO, 05/12:
 * "o chat do nada sobe na conversa").
 *
 * The scroller holds the reader's place when rows are added above only if the element that was its
 * first child is still there and has moved down. Rows could not promise that. A day separator keeps
 * its key, so with the next page of the same day drawn under it it stayed the first child; a work
 * block that took in older steps could come back under another id. Either way the scroller read the
 * page as rows appended at the end, scanned for a turn there, and jumped to the newest question:
 * measured in the Mac's engine on Pixel's conversation, 4,600 px while the reader scrolled up.
 *
 * An edge belongs to the page, not to a row, and lives for as long as the conversation stays open,
 * so the first child before a page is drawn is always still there after it, below the new page's own
 * edge. It is `hidden`: no box, so it takes no gap in the column and is never what the reader sees.
 */
export type PageEdge = { key: string; index: number };

/**
 * The rows the boundary sits on, and the index it had when last seen. `ids` empty is the very start
 * of a conversation that had no rows: rows arriving into it are live.
 *
 * SEVERAL ROWS, NOT ONE. A row can leave under one id and come back under another — a work block
 * that took in older steps — and a boundary that lost its row fell back to its old index, which
 * after a page from the server landed above pointed a hundred rows higher: all of them were drawn
 * at once. The boundary follows the first of its rows that is still there.
 */
type Mark = { ids: readonly string[]; index: number };

/** How many rows a boundary remembers. */
const MARK_ROWS = 8;

/**
 * A day separator is the one row whose place is not its own: it always stands before the first row
 * of its day, so older rows of the same day arriving above move it up past them. A boundary held on
 * one went up with it, and every row it passed was drawn in one go — a whole page from the server,
 * 114 rows, at once. So a boundary is held on the first row after it, and takes the separator along
 * when the separator is directly above that row.
 */
const DAY_ROW = "day-";

function markAt(ids: readonly string[], index: number): Mark {
  const rows: string[] = [];
  for (let at = index; at < ids.length && rows.length < MARK_ROWS; at += 1) {
    const id = ids[at];
    if (id !== undefined && !id.startsWith(DAY_ROW)) rows.push(id);
  }
  return { ids: rows, index: Math.min(index, ids.length) };
}

function place(ids: readonly string[], mark: Mark): number {
  for (const id of mark.ids) {
    const found = ids.indexOf(id);
    if (found === -1) continue;
    const index =
      found > 0 && ids[found - 1]?.startsWith(DAY_ROW) ? found - 1 : found;
    mark.index = index;
    return index;
  }
  return Math.min(mark.index, ids.length);
}
