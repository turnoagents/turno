import { spanOf } from "./date";
import type { CalendarItem } from "./types";

/**
 * Overlapping blocks side by side, as a calendar draws them.
 *
 * Blocks that overlap form a cluster; inside it each block takes the first lane whose last block
 * has already ended, and every block in the cluster is drawn at the cluster's lane count. A cluster
 * that ends starts the count again, so an afternoon with one event does not inherit the morning's
 * two columns.
 */
export type PlacedItem = {
  item: CalendarItem;
  /** Minutes from midnight. */
  start: number;
  end: number;
  /** A run with no length: the grid draws a label at the start, not a rectangle (#569). */
  compact: boolean;
  lane: number;
  lanes: number;
};

export function timedItems(items: readonly CalendarItem[]): CalendarItem[] {
  return items.filter((item) => !item.allDay && item.start);
}

export function packDay(items: readonly CalendarItem[]): PlacedItem[] {
  const sorted = timedItems(items)
    .map((item) => {
      const span = spanOf(item);
      return span ? { item, ...span } : null;
    })
    .filter(
      (
        entry,
      ): entry is {
        item: CalendarItem;
        start: number;
        end: number;
        compact: boolean;
      } => entry !== null,
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const placed: PlacedItem[] = [];
  let cluster: {
    item: CalendarItem;
    start: number;
    end: number;
    compact: boolean;
    lane: number;
  }[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;

  const flush = () => {
    if (cluster.length === 0) return;
    const lanes = laneEnds.length;
    placed.push(...cluster.map((entry) => ({ ...entry, lanes })));
    cluster = [];
    laneEnds = [];
    clusterEnd = -1;
  };

  for (const entry of sorted) {
    if (cluster.length > 0 && entry.start >= clusterEnd) flush();
    // The first lane whose last block has already ended, or a new one.
    let lane = laneEnds.findIndex((end) => end <= entry.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(entry.end);
    } else {
      laneEnds[lane] = entry.end;
    }
    cluster.push({ ...entry, lane });
    clusterEnd = Math.max(clusterEnd, entry.end);
  }
  flush();
  return placed;
}

/** For the agenda lists: all-day things first, then the timed ones, each in time order. */
export function sortedForDay(items: readonly CalendarItem[]): CalendarItem[] {
  return [...items].sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    const startA = a.start ? Date.parse(a.start) : 0;
    const startB = b.start ? Date.parse(b.start) : 0;
    return startA - startB;
  });
}
