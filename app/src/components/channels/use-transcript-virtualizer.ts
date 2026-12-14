import {
  defaultRangeExtractor,
  type Range,
  useVirtualizer,
  type VirtualItem,
} from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useState } from "react";

/**
 * Minimum number of transcript rows before virtualization turns on (#840).
 * Short conversations stay in direct DOM flow with zero virtualizer overhead.
 */
export const VIRTUALIZE_THRESHOLD = 48;

/**
 * Number of newest rows pinned at the end of the transcript so `holdTheRoom`,
 * the streaming fast path, and bottom anchoring never unmount the active turn.
 */
export const TAIL_PINNED_COUNT = 4;

const ESTIMATED_ROW_PX = 96;
const OVERSCAN_ROWS = 6;

function readViewportHeight(el: HTMLDivElement | null): number {
  if (!el) return 0;
  if (el.clientHeight > 0) return el.clientHeight;
  const rect = el.getBoundingClientRect();
  return rect.height > 0 ? rect.height : 0;
}

/**
 * Virtualizes a long `ChatTranscript` using `@tanstack/react-virtual` while keeping
 * normal flex-column flow (via top/gap/bottom spacers), native text selection across
 * visible rows, `holdTheRoom` compatibility, and pinned tail items for active streaming.
 */
export function useTranscriptVirtualizer({
  count,
  viewportRef,
  focusOffset,
  getItemKey,
  threshold = VIRTUALIZE_THRESHOLD,
  tailPinnedCount = TAIL_PINNED_COUNT,
}: {
  count: number;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  /** Offset within `[0, count)` of a search-focused message (`?message=`), or null. */
  focusOffset: number | null;
  getItemKey: (offset: number) => string | number;
  threshold?: number;
  tailPinnedCount?: number;
}) {
  const [viewportHeight, setViewportHeight] = useState(0);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    const sync = () => {
      const next = readViewportHeight(viewportRef.current);
      setViewportHeight((prev) => (prev === next ? prev : next));
    };
    sync();
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewportRef]);

  const enabled = count >= threshold && viewportHeight > 0;

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range);
      const pinnedStart = Math.max(0, range.count - tailPinnedCount);
      const set = new Set<number>(base);
      for (let i = pinnedStart; i < range.count; i += 1) {
        set.add(i);
      }
      if (
        focusOffset !== null &&
        focusOffset >= 0 &&
        focusOffset < range.count
      ) {
        set.add(focusOffset);
      }
      return Array.from(set).sort((a, b) => a - b);
    },
    [focusOffset, tailPinnedCount],
  );

  const virtualizer = useVirtualizer({
    count: enabled ? count : 0,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => ESTIMATED_ROW_PX,
    overscan: OVERSCAN_ROWS,
    enabled,
    getItemKey,
    rangeExtractor,
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const read = () => {
        const rect = el.getBoundingClientRect();
        const width = el.clientWidth || rect.width;
        const height = el.clientHeight || rect.height;
        cb({ width, height });
      };
      read();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(read);
      ro.observe(el);
      return () => ro.disconnect();
    },
    measureElement: (element) => {
      const height = element.getBoundingClientRect().height;
      return height > 0 ? height : ESTIMATED_ROW_PX;
    },
  });

  const virtualItems: readonly VirtualItem[] = enabled
    ? virtualizer.getVirtualItems()
    : [];
  const totalSize = enabled ? virtualizer.getTotalSize() : 0;

  const measureElement = useCallback(
    (node: HTMLElement | null) => {
      if (enabled && node) {
        virtualizer.measureElement(node);
      }
    },
    [enabled, virtualizer],
  );

  const scrollToOffset = useCallback(
    (
      offset: number,
      options?: { align?: "auto" | "start" | "center" | "end" },
    ) => {
      if (!enabled || offset < 0 || offset >= count) return;
      virtualizer.scrollToIndex(offset, {
        align: options?.align ?? "center",
      });
    },
    [count, enabled, virtualizer],
  );

  return {
    enabled,
    virtualItems,
    totalSize,
    measureElement,
    scrollToOffset,
  };
}
