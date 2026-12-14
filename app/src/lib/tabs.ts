/**
 * The app's tabs (#307): conversations, pages and surfaces kept open side by side, as in a browser.
 * A plain click changes what the current tab shows; a new tab is asked for (Cmd/Ctrl+click, middle
 * click, "Open in new tab", "+"). The list is kept per person on this device and comes back when
 * the app is reopened. There is no server in this step.
 *
 * Everything here is plain data and pure functions, so the rules are tested without a screen. The
 * frame mirrors the route into the active tab and turns a tab's href back into a navigation.
 */

/** Past this many tabs, the one not used for the longest time is closed. */
export const MAX_TABS = 10;

/** What a tab draws before its title: the agent's own avatar, or the icon of the kind of page. */
export type TabIcon =
  | { kind: "agent"; botId: string }
  | { kind: "place"; section: string };

export type Tab = {
  id: string;
  /** The tab's page, as the router writes it: pathname, search and hash. */
  href: string;
  /** Empty until the page says its name. */
  title: string;
  icon?: TabIcon;
  /** When the tab was last the one on screen (or opened): the order to close them in. */
  lastUsedAt: number;
};

export type TabsState = {
  tabs: Tab[];
  activeId: string | null;
};

export const HOME_HREF = "/";

export function newTabId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** One tab on Home: where the app opens when nobody has opened anything yet. */
export function initialTabs(now: number, id: string = newTabId()): TabsState {
  return {
    tabs: [{ id, href: HOME_HREF, title: "", lastUsedAt: now }],
    activeId: id,
  };
}

export function activeTab(state: TabsState): Tab | undefined {
  return state.tabs.find((tab) => tab.id === state.activeId);
}

function withUsed(tabs: Tab[], id: string | null, now: number): Tab[] {
  return tabs.map((tab) => (tab.id === id ? { ...tab, lastUsedAt: now } : tab));
}

/**
 * A new tab beside the current one, which becomes the page. The tab it leaves counts as used now,
 * so what gets closed past the limit is always the one nobody has looked at for the longest.
 */
export function openTab(
  state: TabsState,
  page: { href: string; title?: string; icon?: TabIcon },
  now: number,
  id: string = newTabId(),
): TabsState {
  const tab: Tab = {
    id,
    href: page.href,
    title: page.title ?? "",
    icon: page.icon,
    lastUsedAt: now,
  };
  const left = withUsed(state.tabs, state.activeId, now);
  const at = left.findIndex((candidate) => candidate.id === state.activeId);
  const tabs =
    at < 0
      ? [...left, tab]
      : [...left.slice(0, at + 1), tab, ...left.slice(at + 1)];
  while (tabs.length > MAX_TABS) {
    const oldest = tabs
      .filter((candidate) => candidate.id !== id)
      .reduce((least, candidate) =>
        candidate.lastUsedAt < least.lastUsedAt ? candidate : least,
      );
    tabs.splice(tabs.indexOf(oldest), 1);
  }
  return { tabs, activeId: id };
}

/**
 * Opening the app always shows Home (CEO, 13/12): it used to reopen the last tab, so a person who
 * closed the app on a conversation, or on a new one they never sent, landed there every morning.
 * The other tabs stay in the strip. Somebody who keeps one tab keeps one: it becomes Home instead
 * of leaving a tab behind at each launch.
 */
export function arriveHome(
  state: TabsState,
  now: number,
  id: string = newTabId(),
): TabsState {
  const home = state.tabs.find((tab) => tab.href === HOME_HREF);
  if (home) return activateTab(state, home.id, now);
  if (state.tabs.length <= 1) return initialTabs(now, id);
  return openTab(state, { href: HOME_HREF }, now, id);
}

export function activateTab(
  state: TabsState,
  id: string,
  now: number,
): TabsState {
  if (id === state.activeId || !state.tabs.some((tab) => tab.id === id)) {
    return state;
  }
  return {
    tabs: withUsed(withUsed(state.tabs, state.activeId, now), id, now),
    activeId: id,
  };
}

/**
 * Closes a tab. Closing the one on screen goes to the neighbour on its right, or on its left when
 * it was the last. The last tab is never left without a page: it becomes Home.
 */
export function closeTab(state: TabsState, id: string, now: number): TabsState {
  const at = state.tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return initialTabs(now);
  if (id !== state.activeId) return { tabs, activeId: state.activeId };
  const next = tabs[Math.min(at, tabs.length - 1)] as Tab;
  return { tabs: withUsed(tabs, next.id, now), activeId: next.id };
}

/** What the page now says about the tab on screen. Nothing changes when nothing differs. */
export function updateActive(
  state: TabsState,
  page: { href?: string; title?: string; icon?: TabIcon },
): TabsState {
  const current = activeTab(state);
  if (!current) return state;
  const href = page.href ?? current.href;
  const title = page.title ?? current.title;
  const icon = page.icon ?? current.icon;
  const sameIcon =
    JSON.stringify(icon ?? null) === JSON.stringify(current.icon ?? null);
  if (href === current.href && title === current.title && sameIcon) {
    return state;
  }
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === current.id ? { ...tab, href, title, icon } : tab,
    ),
  };
}

/** Puts a tab before another (`beforeId` null: at the end), as dragging does. */
export function moveTab(
  state: TabsState,
  id: string,
  beforeId: string | null,
): TabsState {
  const moving = state.tabs.find((tab) => tab.id === id);
  if (!moving || id === beforeId) return state;
  const rest = state.tabs.filter((tab) => tab.id !== id);
  const at =
    beforeId === null ? rest.length : rest.findIndex((t) => t.id === beforeId);
  if (at < 0) return state;
  const tabs = [...rest.slice(0, at), moving, ...rest.slice(at)];
  const same = tabs.every((tab, index) => tab.id === state.tabs[index]?.id);
  return same ? state : { ...state, tabs };
}

/** The tab next to the active one, going around: `dir` 1 is to the right, -1 to the left. */
export function neighbourId(state: TabsState, dir: 1 | -1): string | null {
  if (state.tabs.length < 2) return null;
  const at = state.tabs.findIndex((tab) => tab.id === state.activeId);
  const next = (Math.max(at, 0) + dir + state.tabs.length) % state.tabs.length;
  return state.tabs[next]?.id ?? null;
}

/** Cmd+1 to Cmd+8 are the first eight tabs; Cmd+9 is always the last, as in a browser. */
export function tabIdForDigit(state: TabsState, digit: number): string | null {
  if (digit < 1 || digit > 9) return null;
  if (digit === 9) return state.tabs[state.tabs.length - 1]?.id ?? null;
  return state.tabs[digit - 1]?.id ?? null;
}

const KEY_PREFIX = "turno.tabs.";

export function tabsStorageKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

function isIcon(value: unknown): value is TabIcon {
  if (!value || typeof value !== "object") return false;
  const icon = value as Record<string, unknown>;
  return (
    (icon.kind === "agent" && typeof icon.botId === "string") ||
    (icon.kind === "place" && typeof icon.section === "string")
  );
}

/** What was saved, or nothing: anything off (old format, hand-edited) is dropped, never thrown. */
export function parseTabs(raw: string | null): TabsState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as { tabs?: unknown; activeId?: unknown };
    if (!Array.isArray(data.tabs)) return null;
    const seen = new Set<string>();
    const tabs: Tab[] = [];
    for (const item of data.tabs.slice(0, MAX_TABS)) {
      const tab = item as Partial<Tab> | null;
      if (
        !tab ||
        typeof tab.id !== "string" ||
        typeof tab.href !== "string" ||
        !tab.href.startsWith("/") ||
        tab.href.startsWith("//") ||
        seen.has(tab.id)
      ) {
        continue;
      }
      seen.add(tab.id);
      tabs.push({
        id: tab.id,
        href: tab.href,
        title: typeof tab.title === "string" ? tab.title : "",
        icon: isIcon(tab.icon) ? tab.icon : undefined,
        lastUsedAt: typeof tab.lastUsedAt === "number" ? tab.lastUsedAt : 0,
      });
    }
    if (tabs.length === 0) return null;
    const activeId =
      typeof data.activeId === "string" && seen.has(data.activeId)
        ? data.activeId
        : (tabs[0] as Tab).id;
    return { tabs, activeId };
  } catch {
    return null;
  }
}

export function loadTabs(
  userId: string,
  storage: Storage | null,
): TabsState | null {
  try {
    return parseTabs(storage?.getItem(tabsStorageKey(userId)) ?? null);
  } catch {
    return null;
  }
}

export function saveTabs(
  userId: string,
  state: TabsState,
  storage: Storage | null,
): void {
  try {
    storage?.setItem(tabsStorageKey(userId), JSON.stringify(state));
  } catch {
    // Private mode or a full disk: the tabs last for this visit only.
  }
}
