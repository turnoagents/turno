import { z } from "zod";

/**
 * The tabs of the panel beside a conversation, one open at a time.
 *
 * ONE PANEL, FIVE TABS. The computer's screen, terminal and files, what the Bot has done, and who
 * the Bot is used to be two panes behind two buttons. They are tabs of one panel, opened by one
 * button that comes back to the tab the person used last.
 */
export const PANEL_TABS = [
  "activity",
  "browser",
  "terminal",
  "files",
  "agent",
] as const;

export type PanelTab = (typeof PANEL_TABS)[number];

/** The route's `?panel=` value. */
export const panelTabSchema = z.enum(PANEL_TABS);

const STORAGE_KEY = "openbot.conversation-panel-tab";

export function isPanelTab(value: unknown): value is PanelTab {
  return PANEL_TABS.some((tab) => tab === value);
}

/** The tab the person used last in this browser. Activity before they have used any. */
export function lastPanelTab(): PanelTab {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isPanelTab(stored) ? stored : "activity";
  } catch {
    return "activity";
  }
}

/** Remember the tab the person chose, so the panel opens on it next time. */
export function rememberPanelTab(tab: PanelTab): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, tab);
  } catch {
    // A browser that refuses storage still switches tabs; it just opens on Activity next time.
  }
}

/**
 * Which tab a conversation's URL asks for, or null when the panel is closed.
 *
 * `?panel=` names it. Older links carry only `?watch` (the Bot's screen, which the sign-in form and
 * the auto-open use) or `?settings` (the Bot's details), and keep meaning those.
 */
export function tabFromSearch(search: {
  panel?: PanelTab;
  watch?: boolean;
  settings?: boolean;
}): PanelTab | null {
  if (search.panel) return search.panel;
  if (search.settings === true) return "agent";
  if (search.watch === true) return "browser";
  return null;
}

/** The search that opens a tab, or closes the panel for null. Keeps `watch` set so other skins see it open. */
export function searchForTab(tab: PanelTab | null): {
  panel: PanelTab | undefined;
  watch: true | undefined;
  settings: undefined;
} {
  return {
    panel: tab ?? undefined,
    watch: tab ? true : undefined,
    settings: undefined,
  };
}
