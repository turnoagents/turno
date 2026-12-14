import type { CardStatus } from "./cards";
import type { BoardItem } from "./queries";

/** The project filter's values in the URL: everything, the items with no project, or one project's id. */
export const PROJECT_ALL = "all";
export const PROJECT_NONE = "none";

export type BoardGroup = "status" | "assignee";

/**
 * Canonical status order kept here as a pure constant so `filter.ts` stays free of runtime
 * dependencies on React Query / client modules.
 */
const ALL_CARD_STATUSES: readonly CardStatus[] = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
];

const VALID_CARD_STATUSES = new Set<string>(ALL_CARD_STATUSES);

const HIDDEN_STATUSES_STORAGE_PREFIX = "turno.board.hiddenStatuses.";

/**
 * The board's filters, owned by the page so the page bar can draw them.
 *
 * `view` is which of the two screens the same filters draw (#702), and `waiting` is the page bar's
 * chip: only the cards that expect the person. `hiddenStatuses` (#788) stores the hidden columns
 * rather than the visible ones so any future status appears automatically by default.
 */
export type BoardFilters = {
  search: string;
  priorities: Set<string>;
  labels: Set<string>;
  people: Set<string>;
  hiddenStatuses: Set<CardStatus>;
  group: BoardGroup;
  view: "board" | "list";
  waiting: boolean;
};

export function emptyBoardFilters(): BoardFilters {
  return {
    search: "",
    priorities: new Set(),
    labels: new Set(),
    people: new Set(),
    hiddenStatuses: new Set(),
    group: "status",
    view: "board",
    waiting: false,
  };
}

/** Statuses that remain visible in `order` after removing `hidden`. */
export function visibleStatuses(
  hidden: ReadonlySet<CardStatus>,
  order: readonly CardStatus[] = ALL_CARD_STATUSES,
): CardStatus[] {
  const shown = order.filter((status) => !hidden.has(status));
  // Safety net: never return zero columns even if a caller passes a malformed set.
  if (shown.length === 0 && order.length > 0) return [order[0]!];
  return shown;
}

/** Whether `status` can still be hidden without leaving zero visible columns. */
export function canHideStatus(
  hidden: ReadonlySet<CardStatus>,
  status: CardStatus,
): boolean {
  if (hidden.has(status)) return false;
  return ALL_CARD_STATUSES.filter((item) => !hidden.has(item)).length > 1;
}

/**
 * Toggle whether `status` is hidden (#788).
 * - If hidden, shows it again.
 * - If visible, hides it unless it is the last visible column.
 */
export function toggleHiddenStatus(
  hidden: ReadonlySet<CardStatus>,
  status: CardStatus,
): Set<CardStatus> {
  const next = new Set(hidden);
  if (next.has(status)) {
    next.delete(status);
    return next;
  }
  if (!canHideStatus(hidden, status)) return next;
  next.add(status);
  return next;
}

/** Hide `status` if it is visible and not the last visible column (#788). */
export function hideStatus(
  hidden: ReadonlySet<CardStatus>,
  status: CardStatus,
): Set<CardStatus> {
  if (hidden.has(status) || !canHideStatus(hidden, status)) {
    return new Set(hidden);
  }
  const next = new Set(hidden);
  next.add(status);
  return next;
}

/** Per-user `localStorage` key for hidden board status columns (#788). */
export function hiddenStatusesStorageKey(userId: string): string {
  return `${HIDDEN_STATUSES_STORAGE_PREFIX}${userId}`;
}

/**
 * Parses a stored JSON array of hidden statuses.
 * Invalid JSON, non-array payloads, unknown status names, and states that would hide every
 * status are ignored safely.
 */
export function parseStoredHidden(
  raw: string | null | undefined,
): Set<CardStatus> {
  if (!raw) return new Set();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  const valid = new Set<CardStatus>();
  for (const entry of parsed) {
    if (typeof entry === "string" && VALID_CARD_STATUSES.has(entry)) {
      valid.add(entry as CardStatus);
    }
  }
  // Never allow a stored value to hide all columns.
  if (valid.size >= ALL_CARD_STATUSES.length) return new Set();
  return valid;
}

export function readStoredHiddenStatuses(
  userId: string | null | undefined,
  storage?: Pick<Storage, "getItem"> | null,
): Set<CardStatus> {
  const id = typeof userId === "string" ? userId.trim() : "";
  if (!id) return new Set();
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return new Set();
  try {
    return parseStoredHidden(store.getItem(hiddenStatusesStorageKey(id)));
  } catch {
    return new Set();
  }
}

export function writeStoredHiddenStatuses(
  userId: string | null | undefined,
  hidden: ReadonlySet<CardStatus>,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
  const id = typeof userId === "string" ? userId.trim() : "";
  if (!id) return;
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return;
  const key = hiddenStatusesStorageKey(id);
  try {
    if (hidden.size === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify([...hidden]));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/** Whether an item or a task belongs to the project the filter names. */
export function inProject(projectId: string | null, filter: string): boolean {
  if (filter === PROJECT_ALL) return true;
  if (filter === PROJECT_NONE) return projectId === null;
  return projectId === filter;
}

/** The Backlog top to bottom: its position, archived and started items left out. */
export function backlogOrder(items: BoardItem[]): BoardItem[] {
  return items
    .filter((item) => !item.archivedAt && !item.taskId)
    .sort((a, b) => a.position - b.position);
}
