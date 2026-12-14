import { describe, expect, test } from "bun:test";
import type { SnapshotElement } from "../src/aria-snapshot";
import {
  createTabSnapshotTracker,
  type DiffPageSnapshot,
  type FullPageSnapshot,
  type LocateableTab,
  type PageSnapshot,
  StaleSnapshotError,
} from "../src/snapshot-diff";

type FakeLocator = {
  selector: string;
  clicked: number;
  typed: string[];
  count(): Promise<number>;
  click(): Promise<void>;
  fill(text: string): Promise<void>;
};

type FakeTab = LocateableTab<FakeLocator> & {
  title(): string;
  setElements(next: SnapshotElement[]): void;
  navigate(nextUrl: string, nextElements?: SnapshotElement[]): void;
  fireSubframeNavigation(): void;
  closeTab(): void;
  snapshot(
    tracker: ReturnType<typeof createTabSnapshotTracker>,
    nextSnapshotId: () => number,
  ): PageSnapshot;
  clickRef(
    tracker: ReturnType<typeof createTabSnapshotTracker>,
    ref: string,
    expectedSnapshotId: number | undefined,
    currentSnapshotId: number,
  ): Promise<FakeLocator>;
};

function createFakeTab(
  initialUrl: string,
  initialElements: SnapshotElement[],
  initialTitle = "Accounts",
): FakeTab {
  let currentUrl = initialUrl;
  const currentTitle = initialTitle;
  let closed = false;
  let elements = [...initialElements];
  const mainFrameToken = { kind: "main-frame" };
  const closeListeners: Array<() => void> = [];
  const navListeners: Array<(frame: unknown) => void> = [];
  const locators = new Map<string, FakeLocator>();

  function locatorFor(selector: string): FakeLocator {
    let existing = locators.get(selector);
    if (!existing) {
      existing = {
        selector,
        clicked: 0,
        typed: [],
        async count() {
          const ref = selector.replace(/^aria-ref=/, "");
          return elements.some((el) => el.ref === ref) ? 1 : 0;
        },
        async click() {
          if ((await this.count()) === 0) {
            throw new Error(`Element ${selector} is not in the live DOM.`);
          }
          this.clicked += 1;
        },
        async fill(text: string) {
          if ((await this.count()) === 0) {
            throw new Error(`Element ${selector} is not in the live DOM.`);
          }
          this.typed.push(text);
        },
      };
      locators.set(selector, existing);
    }
    return existing;
  }

  return {
    url: () => currentUrl,
    title: () => currentTitle,
    isClosed: () => closed,
    mainFrame: () => mainFrameToken,
    on(event: "close" | "framenavigated", listener: (...args: any[]) => void) {
      if (event === "close") {
        closeListeners.push(listener as () => void);
      } else if (event === "framenavigated") {
        navListeners.push(listener as (frame: unknown) => void);
      }
      return this;
    },
    locator(selector: string) {
      return locatorFor(selector);
    },
    setElements(next: SnapshotElement[]) {
      elements = [...next];
    },
    navigate(nextUrl: string, nextElements?: SnapshotElement[]) {
      currentUrl = nextUrl;
      if (nextElements) {
        elements = [...nextElements];
      }
      for (const listener of navListeners) {
        listener(mainFrameToken);
      }
    },
    fireSubframeNavigation() {
      for (const listener of navListeners) {
        listener({ kind: "child-iframe" });
      }
    },
    closeTab() {
      closed = true;
      for (const listener of closeListeners) {
        listener();
      }
    },
    snapshot(tracker, nextSnapshotId) {
      return tracker.record(this, {
        snapshotId: nextSnapshotId(),
        url: currentUrl,
        title: currentTitle,
        truncated: false,
        elements: [...elements],
      });
    },
    async clickRef(tracker, ref, expectedSnapshotId, currentSnapshotId) {
      const locator = await tracker.resolveRef(
        this,
        ref,
        expectedSnapshotId,
        currentSnapshotId,
      );
      await locator.click();
      return locator;
    },
  };
}

const BASE_ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "link", name: "Dashboard", url: "/dashboard" },
  { ref: "e2", role: "link", name: "Accounts", url: "/accounts" },
  { ref: "e3", role: "textbox", name: "Company name", value: "" },
  { ref: "e4", role: "textbox", name: "Region", value: "South" },
  { ref: "e5", role: "checkbox", name: "Priority account", checked: false },
  { ref: "e6", role: "button", name: "Delete draft" },
  { ref: "e7", role: "button", name: "Save changes" },
];

describe("browser snapshot returning only what changed (#759)", () => {
  test("1st read on a tab returns the full element list", () => {
    const tracker = createTabSnapshotTracker();
    let generation = 0;
    const tab = createFakeTab("/accounts/new", BASE_ELEMENTS);

    const first = tab.snapshot(tracker, () => ++generation);

    expect("diff" in first).toBe(false);
    expect((first as FullPageSnapshot).snapshotId).toBe(1);
    expect((first as FullPageSnapshot).elements).toEqual(BASE_ELEMENTS);
    expect(tracker.hasTab(tab)).toBe(true);
    expect(tracker.tabCount()).toBe(1);
  });

  test("2nd identical read on the same tab and URL returns an empty diff with a clear model notice", () => {
    const tracker = createTabSnapshotTracker();
    let generation = 0;
    const tab = createFakeTab("/accounts/new", BASE_ELEMENTS);

    const first = tab.snapshot(tracker, () => ++generation);
    expect("elements" in first).toBe(true);

    const second = tab.snapshot(
      tracker,
      () => ++generation,
    ) as DiffPageSnapshot;

    expect(second.diff).toBe(true);
    expect("elements" in second).toBe(false);
    expect(second.snapshotId).toBe(2);
    expect(second.previousSnapshotId).toBe(1);
    expect(second.notice).toContain("Incremental update from snapshot 1");
    expect(second.notice).toContain("remain valid");
    expect(second.added).toEqual([]);
    expect(second.changed).toEqual([]);
    expect(second.removed).toEqual([]);
    expect(tracker.tabCount()).toBe(1);
  });

  test("reports added, changed and removed elements on the same tab and URL", () => {
    const tracker = createTabSnapshotTracker();
    let generation = 0;
    const tab = createFakeTab("/accounts/new", BASE_ELEMENTS);

    tab.snapshot(tracker, () => ++generation);

    tab.setElements([
      BASE_ELEMENTS[0]!,
      BASE_ELEMENTS[1]!,
      { ref: "e3", role: "textbox", name: "Company name", value: "Northwind" },
      BASE_ELEMENTS[3]!,
      { ref: "e5", role: "checkbox", name: "Priority account", checked: true },
      BASE_ELEMENTS[6]!,
      { ref: "e8", role: "status", name: "Draft saved" },
    ]);

    const second = tab.snapshot(
      tracker,
      () => ++generation,
    ) as DiffPageSnapshot;

    expect(second.diff).toBe(true);
    expect(second.snapshotId).toBe(2);
    expect(second.previousSnapshotId).toBe(1);
    expect(second.added).toEqual([
      { ref: "e8", role: "status", name: "Draft saved" },
    ]);
    expect(second.changed).toEqual([
      { ref: "e3", role: "textbox", name: "Company name", value: "Northwind" },
      { ref: "e5", role: "checkbox", name: "Priority account", checked: true },
    ]);
    expect(second.removed).toEqual(["e6"]);
    expect("elements" in second).toBe(false);
  });

  test("navigation or closing the tab clears the stored snapshot and returns to the full list", () => {
    const tracker = createTabSnapshotTracker();
    let generation = 0;
    const tab = createFakeTab("/accounts/new", BASE_ELEMENTS);

    tab.snapshot(tracker, () => ++generation);
    expect(tracker.hasTab(tab)).toBe(true);

    tab.fireSubframeNavigation();
    expect(tracker.hasTab(tab)).toBe(true);

    const nextElements: SnapshotElement[] = [
      { ref: "e10", role: "heading", name: "Account created" },
      { ref: "e11", role: "link", name: "Back to list", url: "/accounts" },
    ];
    tab.navigate("/accounts/42", nextElements);
    expect(tracker.hasTab(tab)).toBe(false);
    expect(tracker.tabCount()).toBe(0);

    const afterNav = tab.snapshot(tracker, () => ++generation);
    expect("diff" in afterNav).toBe(false);
    expect((afterNav as FullPageSnapshot).elements).toEqual(nextElements);
    expect(tracker.hasTab(tab)).toBe(true);

    tab.navigate("/accounts/42", nextElements);
    expect(tracker.hasTab(tab)).toBe(false);
    const afterReload = tab.snapshot(tracker, () => ++generation);
    expect("diff" in afterReload).toBe(false);
    expect((afterReload as FullPageSnapshot).elements).toEqual(nextElements);

    tab.closeTab();
    expect(tracker.hasTab(tab)).toBe(false);
    expect(tracker.tabCount()).toBe(0);
  });

  test("falls back to returning the full list when the diff would be larger than or equal to the full list", () => {
    const tracker = createTabSnapshotTracker();
    let generation = 0;
    const tab = createFakeTab("/accounts/new", BASE_ELEMENTS);

    tab.snapshot(tracker, () => ++generation);

    const replacedElements: SnapshotElement[] = [
      { ref: "e20", role: "button", name: "Confirm deletion" },
      { ref: "e21", role: "button", name: "Cancel" },
    ];
    tab.setElements(replacedElements);

    const afterWholesaleSwap = tab.snapshot(tracker, () => ++generation);
    expect("diff" in afterWholesaleSwap).toBe(false);
    expect((afterWholesaleSwap as FullPageSnapshot).elements).toEqual(
      replacedElements,
    );

    const allChanged: SnapshotElement[] = [
      { ref: "e20", role: "button", name: "Confirm deletion", disabled: true },
      { ref: "e21", role: "button", name: "Cancel", disabled: true },
    ];
    tab.setElements(allChanged);

    const afterAllChanged = tab.snapshot(tracker, () => ++generation);
    expect("diff" in afterAllChanged).toBe(false);
    expect((afterAllChanged as FullPageSnapshot).elements).toEqual(allChanged);
  });

  test("an older ref from a full snapshot before a diff remains clickable, while removed or post-navigation refs are rejected", async () => {
    const tracker = createTabSnapshotTracker();
    let generation = 0;
    const tab = createFakeTab("/accounts/new", BASE_ELEMENTS);

    const first = tab.snapshot(tracker, () => ++generation) as FullPageSnapshot;
    expect(first.snapshotId).toBe(1);

    tab.setElements([
      BASE_ELEMENTS[0]!,
      BASE_ELEMENTS[1]!,
      { ref: "e3", role: "textbox", name: "Company name", value: "Northwind" },
      BASE_ELEMENTS[3]!,
      BASE_ELEMENTS[4]!,
      BASE_ELEMENTS[6]!,
    ]);
    const second = tab.snapshot(
      tracker,
      () => ++generation,
    ) as DiffPageSnapshot;
    expect(second.diff).toBe(true);
    expect(second.snapshotId).toBe(2);
    expect(second.changed.map((el) => el.ref)).toEqual(["e3"]);
    expect(second.removed).toEqual(["e6"]);

    const saveWithOldId = await tab.clickRef(
      tracker,
      "e7",
      first.snapshotId,
      generation,
    );
    expect(saveWithOldId.clicked).toBe(1);

    const saveWithNewId = await tab.clickRef(
      tracker,
      "e7",
      second.snapshotId,
      generation,
    );
    expect(saveWithNewId.clicked).toBe(2);

    await expect(
      tab.clickRef(tracker, "e6", first.snapshotId, generation),
    ).rejects.toThrow(StaleSnapshotError);

    tab.navigate("/accounts/saved", [
      { ref: "e7", role: "button", name: "Different button on new page" },
    ]);
    generation += 1;
    await expect(
      tab.clickRef(tracker, "e7", first.snapshotId, generation),
    ).rejects.toThrow(StaleSnapshotError);
    await expect(
      tab.clickRef(tracker, "e7", second.snapshotId, generation),
    ).rejects.toThrow(StaleSnapshotError);
  });
});
