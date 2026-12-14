/**
 * Incremental `/snapshot` diffs per browser tab (#759).
 *
 * When a Bot snapshots the same tab at the same URL without an intervening navigation, sending the
 * full accessibility element list repeats every unchanged navigation link, sidebar item and form
 * control on every turn. This module keeps at most one baseline snapshot per tab (`Page`), computes
 * the added/changed/removed delta against that baseline, and falls back to the full element list on
 * the first read of a tab, after any navigation or tab close, or whenever the diff representation
 * would be at least as large as the full list.
 *
 * Crucially, refs handed out in an earlier snapshot on the same un-navigated document remain valid
 * across subsequent diff snapshots: unchanged elements are omitted from the diff precisely because
 * the Bot still holds their refs from the earlier snapshot.
 *
 * Kept free of runtime Playwright imports (like `sessions.ts` and `live-page.ts`) so the diffing,
 * per-tab lifecycle and ref-validity rules can be unit-tested without launching a browser.
 */
import type { Locator, Page } from "playwright";
import type { SnapshotElement } from "./aria-snapshot";

export type FullPageSnapshot = {
  snapshotId: number;
  url: string;
  title: string;
  truncated: boolean;
  elements: SnapshotElement[];
};

export type DiffPageSnapshot = {
  snapshotId: number;
  previousSnapshotId: number;
  url: string;
  title: string;
  truncated: boolean;
  diff: true;
  notice: string;
  added: SnapshotElement[];
  changed: SnapshotElement[];
  removed: string[];
};

export type PageSnapshot = FullPageSnapshot | DiffPageSnapshot;

export type SnapshotElementsDiff = {
  added: SnapshotElement[];
  changed: SnapshotElement[];
  removed: string[];
};

/**
 * Minimal structural subset of Playwright's `Page` used for per-tab baseline tracking and ref
 * resolution. Every real Playwright `Page` satisfies this interface.
 */
export type SnapshotTab = {
  url(): string;
  isClosed?(): boolean;
  mainFrame?(): unknown;
  on?(event: "close", listener: () => void): unknown;
  on?(event: "framenavigated", listener: (frame: unknown) => void): unknown;
};

export type LocateableTab<
  TLocator extends { count(): Promise<number> } = Locator,
> = SnapshotTab & {
  locator(selector: string): TLocator;
};

export class StaleSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StaleSnapshotError";
  }
}

export function staleSnapshotMessage(
  expectedSnapshotId: number,
  currentSnapshotId: number,
): string {
  return `That list of elements is out of date: it was taken for snapshot ${expectedSnapshotId} and the page is now at ${currentSnapshotId}. Take a new snapshot and use the refs from it.`;
}

export function missingRefMessage(ref: string): string {
  return `Nothing on this page has the ref ${ref}. Take a new snapshot and use the refs it returns.`;
}

export function diffNotice(
  previousSnapshotId: number,
  firstSnapshotId = previousSnapshotId,
): string {
  const validRange =
    firstSnapshotId === previousSnapshotId
      ? `snapshot ${previousSnapshotId}`
      : `snapshots ${firstSnapshotId}..${previousSnapshotId}`;
  return (
    `Incremental update from snapshot ${previousSnapshotId} on the same page. ` +
    `Only added, changed, and removed elements are listed; unchanged elements and their refs from ${validRange} remain valid.`
  );
}

function sameOptions(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function sameSnapshotElement(
  left: SnapshotElement,
  right: SnapshotElement,
): boolean {
  return (
    left.ref === right.ref &&
    left.role === right.role &&
    left.name === right.name &&
    left.value === right.value &&
    left.disabled === right.disabled &&
    left.checked === right.checked &&
    left.url === right.url &&
    sameOptions(left.options, right.options)
  );
}

/**
 * Compute added, changed and removed elements between two snapshots of the same tab and URL.
 */
export function diffSnapshotElements(
  previous: readonly SnapshotElement[],
  current: readonly SnapshotElement[],
): SnapshotElementsDiff {
  const previousByRef = new Map<string, SnapshotElement>();
  for (const element of previous) {
    previousByRef.set(element.ref, element);
  }

  const currentRefs = new Set<string>();
  const added: SnapshotElement[] = [];
  const changed: SnapshotElement[] = [];

  for (const element of current) {
    currentRefs.add(element.ref);
    const prior = previousByRef.get(element.ref);
    if (!prior) {
      added.push(element);
    } else if (!sameSnapshotElement(prior, element)) {
      changed.push(element);
    }
  }

  const removed: string[] = [];
  for (const element of previous) {
    if (!currentRefs.has(element.ref)) {
      removed.push(element.ref);
    }
  }

  return { added, changed, removed };
}

/**
 * Whether returning the diff saves payload compared to returning the full element list.
 *
 * An identical second read (empty diff) always uses the diff representation so the model is told
 * nothing changed. When changes exist, the serialized size of the non-empty diff lists (`added`,
 * `changed`, `removed`) must be strictly smaller than the serialized full `elements` list; if the
 * diff is at least as large as the full list, `/snapshot` falls back to returning the full list.
 */
export function isDiffSmallerThanFull(
  diff: SnapshotElementsDiff,
  current: readonly SnapshotElement[],
): boolean {
  if (
    diff.added.length === 0 &&
    diff.changed.length === 0 &&
    diff.removed.length === 0
  ) {
    return true;
  }
  if (current.length === 0) {
    return false;
  }
  const diffLength =
    (diff.added.length > 0 ? JSON.stringify(diff.added).length : 0) +
    (diff.changed.length > 0 ? JSON.stringify(diff.changed).length : 0) +
    (diff.removed.length > 0 ? JSON.stringify(diff.removed).length : 0);
  const fullLength = JSON.stringify(current).length;
  return diffLength < fullLength;
}

type TabSnapshotBaseline = {
  /** First snapshotId in the unbroken same-document chain on this tab. */
  firstSnapshotId: number;
  /** Most recent snapshotId recorded on this tab. */
  snapshotId: number;
  /** URL of the tab when `snapshotId` was taken. */
  url: string;
  /** Main-frame navigation counter when `snapshotId` was taken. */
  navigationEpoch: number;
  /** Latest full element list for this tab (at most one stored per tab). */
  elements: SnapshotElement[];
  /** Present refs in `elements` for O(1) membership checks. */
  refs: Set<string>;
};

export type RecordSnapshotInput = {
  snapshotId: number;
  url: string;
  title: string;
  truncated: boolean;
  elements: SnapshotElement[];
  /** Force a full snapshot response even if the tab has a matching baseline. */
  forceFull?: boolean;
};

export function createTabSnapshotTracker() {
  const baselines = new WeakMap<SnapshotTab, TabSnapshotBaseline>();
  const navigationEpochs = new WeakMap<SnapshotTab, number>();
  const hookedTabs = new WeakSet<SnapshotTab>();
  const trackedTabs = new Set<SnapshotTab>();

  function bumpNavigation(tab: SnapshotTab): void {
    navigationEpochs.set(tab, (navigationEpochs.get(tab) ?? 0) + 1);
    baselines.delete(tab);
    trackedTabs.delete(tab);
  }

  function forgetTab(tab: SnapshotTab): void {
    baselines.delete(tab);
    trackedTabs.delete(tab);
  }

  function observeTab(tab: SnapshotTab): void {
    if (tab.isClosed?.()) {
      forgetTab(tab);
      return;
    }
    if (hookedTabs.has(tab)) return;
    hookedTabs.add(tab);
    tab.on?.("close", () => {
      forgetTab(tab);
    });
    tab.on?.("framenavigated", (frame: unknown) => {
      if (!tab.mainFrame || frame === tab.mainFrame()) {
        bumpNavigation(tab);
      }
    });
  }

  return {
    /**
     * Record a new snapshot for `tab` and return either an incremental diff or the full element
     * list. Replaces the tab's previous baseline so at most one snapshot is ever kept per tab.
     */
    record(tab: SnapshotTab, input: RecordSnapshotInput): PageSnapshot {
      observeTab(tab);
      const epoch = navigationEpochs.get(tab) ?? 0;
      const previous = baselines.get(tab);
      const sameDocument =
        !input.forceFull &&
        previous !== undefined &&
        previous.url === input.url &&
        previous.navigationEpoch === epoch;

      const refs = new Set(input.elements.map((element) => element.ref));

      if (sameDocument && previous) {
        const diff = diffSnapshotElements(previous.elements, input.elements);
        if (isDiffSmallerThanFull(diff, input.elements)) {
          baselines.set(tab, {
            firstSnapshotId: previous.firstSnapshotId,
            snapshotId: input.snapshotId,
            url: input.url,
            navigationEpoch: epoch,
            elements: input.elements,
            refs,
          });
          trackedTabs.add(tab);
          return {
            snapshotId: input.snapshotId,
            previousSnapshotId: previous.snapshotId,
            url: input.url,
            title: input.title,
            truncated: input.truncated,
            diff: true,
            notice: diffNotice(previous.snapshotId, previous.firstSnapshotId),
            added: diff.added,
            changed: diff.changed,
            removed: diff.removed,
          };
        }
      }

      baselines.set(tab, {
        firstSnapshotId:
          sameDocument && previous
            ? previous.firstSnapshotId
            : input.snapshotId,
        snapshotId: input.snapshotId,
        url: input.url,
        navigationEpoch: epoch,
        elements: input.elements,
        refs,
      });
      trackedTabs.add(tab);
      return {
        snapshotId: input.snapshotId,
        url: input.url,
        title: input.title,
        truncated: input.truncated,
        elements: input.elements,
      };
    },

    /**
     * Clear the stored snapshot for `tab` (called on explicit navigation or tab teardown).
     */
    clearTab(tab: SnapshotTab): void {
      bumpNavigation(tab);
    },

    /**
     * Clear all stored tab snapshots for this session (called on browser reset, stop or handback).
     */
    clearAll(): void {
      for (const tab of [...trackedTabs]) {
        bumpNavigation(tab);
      }
    },

    /**
     * Whether `tab` currently holds a stored snapshot baseline.
     */
    hasTab(tab: SnapshotTab): boolean {
      if (tab.isClosed?.()) {
        forgetTab(tab);
        return false;
      }
      return baselines.has(tab);
    },

    /**
     * Number of open tabs currently holding a stored snapshot baseline (at most 1 per open tab).
     */
    tabCount(): number {
      for (const tab of [...trackedTabs]) {
        if (tab.isClosed?.() || !baselines.has(tab)) {
          trackedTabs.delete(tab);
        }
      }
      return trackedTabs.size;
    },

    /**
     * Verify that `expectedSnapshotId` and `ref` may be used to act on `tab` when the session is at
     * `currentSnapshotId`.
     *
     * Accepts any `snapshotId` from the current un-navigated document chain on `tab`
     * (`firstSnapshotId .. snapshotId`) as long as `ref` has not been removed in a later snapshot
     * on that chain. Rejects any `snapshotId` from before a navigation, tab switch, handback or
     * reset with `StaleSnapshotError`.
     */
    assertValidRef(
      tab: SnapshotTab,
      ref: string,
      expectedSnapshotId: number | undefined,
      currentSnapshotId: number,
    ): void {
      if (expectedSnapshotId === undefined) return;
      const epoch = navigationEpochs.get(tab) ?? 0;
      const baseline = baselines.get(tab);
      const activeBaseline =
        baseline &&
        !tab.isClosed?.() &&
        baseline.url === tab.url() &&
        baseline.navigationEpoch === epoch &&
        baseline.snapshotId === currentSnapshotId
          ? baseline
          : undefined;

      if (activeBaseline) {
        if (
          expectedSnapshotId < activeBaseline.firstSnapshotId ||
          expectedSnapshotId > activeBaseline.snapshotId
        ) {
          throw new StaleSnapshotError(
            staleSnapshotMessage(expectedSnapshotId, currentSnapshotId),
          );
        }
        if (
          expectedSnapshotId < activeBaseline.snapshotId &&
          !activeBaseline.refs.has(ref)
        ) {
          throw new StaleSnapshotError(missingRefMessage(ref));
        }
        return;
      }

      if (expectedSnapshotId !== currentSnapshotId) {
        throw new StaleSnapshotError(
          staleSnapshotMessage(expectedSnapshotId, currentSnapshotId),
        );
      }
    },

    /**
     * Resolve `ref` to a Playwright locator on `tab`, enforcing snapshot validity across full and
     * diff snapshots.
     */
    locateRef<TLocator extends { count(): Promise<number> } = Locator>(
      tab: LocateableTab<TLocator>,
      ref: string,
      expectedSnapshotId: number | undefined,
      currentSnapshotId: number,
    ): TLocator {
      this.assertValidRef(tab, ref, expectedSnapshotId, currentSnapshotId);
      return tab.locator(`aria-ref=${ref}`);
    },

    /**
     * Resolve `ref` to a live locator on `tab`, refusing both stale snapshot ids and refs that no
     * longer match any element on the page.
     */
    async resolveRef<TLocator extends { count(): Promise<number> } = Locator>(
      tab: LocateableTab<TLocator>,
      ref: string,
      expectedSnapshotId: number | undefined,
      currentSnapshotId: number,
    ): Promise<TLocator> {
      const locator = this.locateRef(
        tab,
        ref,
        expectedSnapshotId,
        currentSnapshotId,
      );
      if ((await locator.count()) === 0) {
        throw new StaleSnapshotError(missingRefMessage(ref));
      }
      return locator;
    },
  };
}

export type TabSnapshotTracker = ReturnType<typeof createTabSnapshotTracker>;

/**
 * Convenience helper for `Page` typing at call sites that hold a full Playwright `Page`.
 */
export type PlaywrightPage = Page;
