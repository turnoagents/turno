import { describe, expect, test } from "bun:test";
import {
  activateTab,
  activeTab,
  arriveHome,
  closeTab,
  initialTabs,
  loadTabs,
  MAX_TABS,
  moveTab,
  neighbourId,
  openTab,
  parseTabs,
  saveTabs,
  tabIdForDigit,
  tabsStorageKey,
  updateActive,
} from "@/lib/tabs";

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
}

/** A state with tabs a, b, c… on /a, /b, /c…, the first active. */
function stateOf(count: number) {
  let state = initialTabs(0, "t1");
  state = updateActive(state, { href: "/p1", title: "P1" });
  for (let n = 2; n <= count; n += 1) {
    state = openTab(state, { href: `/p${n}`, title: `P${n}` }, n, `t${n}`);
  }
  return activateTab(state, "t1", 100);
}

describe("tabs store (#307)", () => {
  test("the app starts with one tab on Home", () => {
    const state = initialTabs(5, "x");
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]?.href).toBe("/");
    expect(state.activeId).toBe("x");
  });

  test("a new tab opens beside the current one and becomes the page", () => {
    let state = stateOf(3); // t1 t2 t3, t1 active
    state = openTab(state, { href: "/new", title: "New" }, 200, "n");
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t1", "n", "t2", "t3"]);
    expect(state.activeId).toBe("n");
  });

  test("a plain navigation changes the current tab and no other", () => {
    const state = updateActive(stateOf(3), { href: "/other", title: "Other" });
    expect(state.tabs.map((tab) => tab.href)).toEqual(["/other", "/p2", "/p3"]);
    // Nothing differs, nothing is rebuilt: the same object comes back.
    expect(updateActive(state, { href: "/other", title: "Other" })).toBe(state);
  });

  test("past ten tabs the one unused for the longest is closed, never the new one", () => {
    let state = stateOf(MAX_TABS); // t1..t10, t1 active again at 100
    expect(state.tabs).toHaveLength(MAX_TABS);
    // t2 was left first (used at 2) and has not been looked at since.
    state = openTab(state, { href: "/eleven" }, 300, "t11");
    expect(state.tabs).toHaveLength(MAX_TABS);
    expect(state.tabs.some((tab) => tab.id === "t2")).toBe(false);
    expect(state.tabs.some((tab) => tab.id === "t11")).toBe(true);
    expect(state.activeId).toBe("t11");
  });

  test("a tab looked at again is no longer the oldest", () => {
    let state = stateOf(MAX_TABS);
    state = activateTab(state, "t2", 250);
    state = activateTab(state, "t1", 260);
    state = openTab(state, { href: "/x" }, 300, "t11");
    expect(state.tabs.some((tab) => tab.id === "t2")).toBe(true);
    // t3 is now the one nobody opened for the longest.
    expect(state.tabs.some((tab) => tab.id === "t3")).toBe(false);
  });

  test("closing the page on screen goes to the tab on its right, or on its left at the end", () => {
    let state = activateTab(stateOf(3), "t2", 10);
    state = closeTab(state, "t2", 20);
    expect(state.activeId).toBe("t3");
    state = closeTab(state, "t3", 30);
    expect(state.activeId).toBe("t1");
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t1"]);
  });

  test("closing another tab keeps the page where it is", () => {
    const state = closeTab(stateOf(3), "t3", 20);
    expect(state.activeId).toBe("t1");
    expect(state.tabs).toHaveLength(2);
  });

  test("closing the last tab leaves Home, never nothing", () => {
    const state = closeTab(stateOf(1), "t1", 20);
    expect(state.tabs).toHaveLength(1);
    expect(activeTab(state)?.href).toBe("/");
  });

  test("dragging puts a tab before another, or at the end", () => {
    const state = stateOf(4);
    expect(moveTab(state, "t4", "t2").tabs.map((tab) => tab.id)).toEqual([
      "t1",
      "t4",
      "t2",
      "t3",
    ]);
    expect(moveTab(state, "t1", null).tabs.map((tab) => tab.id)).toEqual([
      "t2",
      "t3",
      "t4",
      "t1",
    ]);
    // Dropped where it was: the same state, nothing to save.
    expect(moveTab(state, "t2", "t3")).toBe(state);
  });

  test("the neighbour goes around; with one tab there is none", () => {
    const state = stateOf(3);
    expect(neighbourId(state, 1)).toBe("t2");
    expect(neighbourId(state, -1)).toBe("t3");
    expect(neighbourId(stateOf(1), 1)).toBeNull();
  });

  test("digits go straight to a tab, and 9 is the last one", () => {
    const state = stateOf(4);
    expect(tabIdForDigit(state, 1)).toBe("t1");
    expect(tabIdForDigit(state, 3)).toBe("t3");
    expect(tabIdForDigit(state, 5)).toBeNull();
    expect(tabIdForDigit(state, 9)).toBe("t4");
    expect(tabIdForDigit(state, 0)).toBeNull();
  });

  test("tabs are kept per person and come back; a broken save is ignored", () => {
    const storage = memory();
    const state = openTab(
      stateOf(2),
      {
        href: "/channel/c1",
        title: "Xavi",
        icon: { kind: "agent", botId: "b1" },
      },
      50,
      "n",
    );
    saveTabs("ana", state, storage);
    expect(loadTabs("ana", storage)).toEqual(state);
    // Another person on the same device starts empty.
    expect(loadTabs("bia", storage)).toBeNull();
    storage.setItem(tabsStorageKey("ana"), "{not json");
    expect(loadTabs("ana", storage)).toBeNull();
  });

  test("what is read back is checked: bad hrefs, duplicates and a missing active tab", () => {
    const parsed = parseTabs(
      JSON.stringify({
        tabs: [
          { id: "a", href: "/ok", title: "Ok", lastUsedAt: 1 },
          { id: "a", href: "/dup", title: "Dup", lastUsedAt: 2 },
          { id: "b", href: "https://evil.example", title: "Evil" },
          { id: "c", href: "//evil.example", title: "Evil" },
          { id: "d", href: "/two", title: 5, icon: { kind: "nope" } },
        ],
        activeId: "gone",
      }),
    );
    expect(parsed?.tabs.map((tab) => tab.id)).toEqual(["a", "d"]);
    expect(parsed?.tabs[1]?.title).toBe("");
    expect(parsed?.tabs[1]?.icon).toBeUndefined();
    expect(parsed?.activeId).toBe("a");
    expect(parseTabs(JSON.stringify({ tabs: [] }))).toBeNull();
  });

  test("never more than ten tabs are read back", () => {
    const tabs = Array.from({ length: 14 }, (_, n) => ({
      id: `t${n}`,
      href: `/p${n}`,
    }));
    expect(
      parseTabs(JSON.stringify({ tabs, activeId: "t0" }))?.tabs,
    ).toHaveLength(MAX_TABS);
  });
});

describe("arriveHome: opening the app shows Home", () => {
  const tab = (id: string, href: string, lastUsedAt = 1) => ({
    id,
    href,
    title: id,
    lastUsedAt,
  });
  test("one tab left on a conversation becomes Home, and no tab is added", () => {
    for (const href of ["/channel/new?agent=assistente", "/channel/abc"]) {
      const next = arriveHome(
        { tabs: [tab("a", href)], activeId: "a" },
        9,
        "home",
      );
      expect(next.tabs.map((entry) => entry.href)).toEqual(["/"]);
      expect(next.activeId).toBe("home");
    }
  });
  test("several tabs stay open, with Home on screen", () => {
    const next = arriveHome(
      { tabs: [tab("a", "/channel/a"), tab("b", "/bots")], activeId: "a" },
      9,
      "home",
    );
    expect(next.tabs.map((entry) => entry.href)).toEqual([
      "/channel/a",
      "/",
      "/bots",
    ]);
    expect(next.activeId).toBe("home");
  });
  test("a Home tab already there is the one shown, however many launches", () => {
    const state = {
      tabs: [tab("a", "/channel/a"), tab("h", "/")],
      activeId: "a",
    };
    const once = arriveHome(state, 9);
    expect(once.activeId).toBe("h");
    expect(arriveHome(once, 10).tabs).toHaveLength(2);
  });
});
