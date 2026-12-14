import { expect, test } from "bun:test";
import {
  backlogOrder,
  canHideStatus,
  emptyBoardFilters,
  hiddenStatusesStorageKey,
  hideStatus,
  inProject,
  PROJECT_ALL,
  PROJECT_NONE,
  parseStoredHidden,
  readStoredHiddenStatuses,
  toggleHiddenStatus,
  visibleStatuses,
  writeStoredHiddenStatuses,
} from "../src/lib/board/filter";
import type { CardStatus } from "../src/lib/board/cards";
import type { BoardItem } from "../src/lib/board/queries";

const item = (id: string, patch: Partial<BoardItem>): BoardItem => ({
  id,
  title: id,
  bodyMd: "",
  projectId: null,
  priority: "media",
  position: 0,
  assigneeAgentId: null,
  createdByKind: "person",
  createdById: "me",
  taskId: null,
  startedAt: null,
  archivedAt: null,
  createdAt: "",
  updatedAt: "",
  ...patch,
});

test("the project filter shows all, the unfiled, or one project", () => {
  expect(inProject("p1", PROJECT_ALL)).toBe(true);
  expect(inProject(null, PROJECT_ALL)).toBe(true);
  expect(inProject(null, PROJECT_NONE)).toBe(true);
  expect(inProject("p1", PROJECT_NONE)).toBe(false);
  expect(inProject("p1", "p1")).toBe(true);
  expect(inProject("p2", "p1")).toBe(false);
  expect(inProject(null, "p1")).toBe(false);
});

test("the Backlog lists by position and leaves out archived and started items", () => {
  const order = backlogOrder([
    item("c", { position: 3 }),
    item("a", { position: 1 }),
    item("arquivado", { position: 0, archivedAt: "2026-11-13" }),
    item("comecado", { position: 0, taskId: "t1" }),
    item("b", { position: 2 }),
  ]).map((row) => row.id);
  expect(order).toEqual(["a", "b", "c"]);
});

test("hiddenStatuses starts empty and hides/shows columns without ever hiding the last one (#788)", () => {
  const initial = emptyBoardFilters().hiddenStatuses;
  expect(initial.size).toBe(0);
  expect(visibleStatuses(initial)).toEqual([
    "backlog",
    "todo",
    "in_progress",
    "in_review",
    "done",
  ]);

  // Hide one status, then show it again
  const hiddenReview = toggleHiddenStatus(initial, "in_review");
  expect(visibleStatuses(hiddenReview)).toEqual([
    "backlog",
    "todo",
    "in_progress",
    "done",
  ]);
  expect(toggleHiddenStatus(hiddenReview, "in_review").size).toBe(0);

  // Hide 4 of 5 statuses: the 5th cannot be hidden
  const fourHidden = new Set<CardStatus>([
    "backlog",
    "todo",
    "in_progress",
    "done",
  ]);
  expect(canHideStatus(fourHidden, "in_review")).toBe(false);
  const attempted = toggleHiddenStatus(fourHidden, "in_review");
  expect(visibleStatuses(attempted)).toEqual(["in_review"]);
  expect(hideStatus(fourHidden, "in_review").has("in_review")).toBe(false);
});

test("parseStoredHidden ignores invalid JSON, unknown statuses, and all-hidden payloads (#788)", () => {
  expect(parseStoredHidden(null).size).toBe(0);
  expect(parseStoredHidden("").size).toBe(0);
  expect(parseStoredHidden("{not json").size).toBe(0);
  expect(parseStoredHidden('{"in_review":true}').size).toBe(0);

  const partial = parseStoredHidden(
    JSON.stringify(["in_review", "unknown_status", 123, "done"]),
  );
  expect([...partial].sort()).toEqual(["done", "in_review"]);

  // Storing all 5 statuses is rejected so at least one column stays visible
  const allFive = parseStoredHidden(
    JSON.stringify(["backlog", "todo", "in_progress", "in_review", "done"]),
  );
  expect(allFive.size).toBe(0);
});

test("stored hidden statuses are isolated per user in storage (#788)", () => {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, value);
    },
    removeItem: (key: string) => {
      backing.delete(key);
    },
  };

  writeStoredHiddenStatuses(
    "user-ana",
    new Set<CardStatus>(["in_review", "done"]),
    storage,
  );
  expect(backing.has(hiddenStatusesStorageKey("user-ana"))).toBe(true);
  expect([...readStoredHiddenStatuses("user-ana", storage)].sort()).toEqual([
    "done",
    "in_review",
  ]);
  expect(readStoredHiddenStatuses("user-bia", storage).size).toBe(0);

  writeStoredHiddenStatuses("user-ana", new Set(), storage);
  expect(backing.has(hiddenStatusesStorageKey("user-ana"))).toBe(false);
});
