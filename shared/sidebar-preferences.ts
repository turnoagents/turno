/**
 * The sidebar's items and sections, as the server validates them and the app draws them.
 *
 * ONE LIST FOR BOTH SIDES. The saved preference is an order and a visibility per item; a name the
 * app no longer ships must not survive in a row, and an item the app adds must appear for people
 * who saved before it existed. The server reconciles both with this list, and the screen uses the
 * same ids.
 *
 * `countable` is what makes `when_active` meaningful: the item has a badge or a count somewhere.
 * The others may be `always` or `more`, never `when_active`.
 */
export const SIDEBAR_SECTIONS = ["main", "tools", "agents", "account"] as const;
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];

export const SIDEBAR_ITEMS = [
  { id: "home", section: "main", countable: false },
  { id: "tasks", section: "tools", countable: true },
  { id: "bots", section: "agents", countable: true },
  { id: "projects", section: "agents", countable: true },
  { id: "routines", section: "tools", countable: true },
  { id: "skills", section: "tools", countable: false },
  { id: "knowledge", section: "tools", countable: false },
  { id: "connections", section: "tools", countable: false },
  { id: "settings", section: "account", countable: false },
] as const;

export type SidebarItemId = (typeof SIDEBAR_ITEMS)[number]["id"];
export type SidebarVisibility = "always" | "more" | "when_active";

export type SidebarItemPreference = {
  id: SidebarItemId;
  visibility: SidebarVisibility;
};

export const SIDEBAR_ITEM_IDS = SIDEBAR_ITEMS.map((item) => item.id);
export const COUNTABLE_SIDEBAR_ITEM_IDS = SIDEBAR_ITEMS.filter(
  (item) => item.countable,
).map((item) => item.id);

/** The order and visibility a person starts with: the work at hand, then the rest in More. */
export const DEFAULT_SIDEBAR_ITEMS: readonly SidebarItemPreference[] = [
  { id: "home", visibility: "always" },
  { id: "tasks", visibility: "always" },
  { id: "bots", visibility: "always" },
  { id: "projects", visibility: "more" },
  { id: "routines", visibility: "more" },
  { id: "skills", visibility: "more" },
  { id: "knowledge", visibility: "more" },
  { id: "connections", visibility: "more" },
  { id: "settings", visibility: "always" },
];

export const DEFAULT_SIDEBAR_SECTIONS: readonly SidebarSection[] = [
  ...SIDEBAR_SECTIONS,
];

export function isSidebarItemId(value: unknown): value is SidebarItemId {
  return (
    typeof value === "string" &&
    (SIDEBAR_ITEM_IDS as readonly string[]).includes(value)
  );
}

export function isSidebarSection(value: unknown): value is SidebarSection {
  return (
    typeof value === "string" &&
    (SIDEBAR_SECTIONS as readonly string[]).includes(value)
  );
}

export function isSidebarVisibility(
  value: unknown,
): value is SidebarVisibility {
  return value === "always" || value === "more" || value === "when_active";
}

export function isCountableSidebarItem(id: SidebarItemId): boolean {
  return (COUNTABLE_SIDEBAR_ITEM_IDS as readonly string[]).includes(id);
}
