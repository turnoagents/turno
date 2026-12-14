import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * The app's colours and motion, read from its own stylesheet.
 *
 * Every text colour the skin draws must meet WCAG AA (4.5:1) on the surface it sits on, and every
 * icon 3:1 (WCAG 1.4.11), in light and in dark. The old look's own greys did not: its "YOUR WORKSPACE"
 * label measured 2.7:1 and its page description 3.0:1. The pairs below are the ones the frame and
 * its screens actually draw, so a token changed later is measured where it is used.
 */

const css = readFileSync(
  new URL("../src/styles/app-look.css", import.meta.url),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No ${selector} block`);
  const body = css.slice(start, css.indexOf("}", start));
  const found: Record<string, string> = {};
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    found[match[1]] = match[2].trim();
  }
  return found;
}

const themes = {
  light: tokens(":root"),
  dark: tokens(".dark"),
};

function channels(hex: string) {
  const value = hex.slice(1);
  return [0, 2, 4].map(
    (at) => Number.parseInt(value.slice(at, at + 2), 16) / 255,
  );
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio of two opaque sRGB colours. */
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const TEXT = 4.5;
const ICON = 3;

/** [foreground token, the surface it sits on, minimum, where it is drawn] */
const PAIRS: Array<[string, string, number, string]> = [
  ["--foreground", "--background", TEXT, "page text"],
  ["--foreground", "--app-sidebar", TEXT, "product name"],
  ["--foreground", "--app-tab", TEXT, "computer pane tab"],
  ["--muted-foreground", "--background", TEXT, "muted text"],
  ["--muted-foreground", "--card", TEXT, "muted text on a card"],
  ["--muted-foreground", "--muted", TEXT, "muted text on muted"],
  ["--card-foreground", "--card", TEXT, "cards"],
  ["--popover-foreground", "--popover", TEXT, "menus"],
  ["--primary-foreground", "--primary", TEXT, "primary buttons"],
  ["--secondary-foreground", "--secondary", TEXT, "secondary buttons"],
  ["--accent-foreground", "--accent", TEXT, "hovered rows"],
  ["--destructive", "--background", TEXT, "errors"],
  ["--destructive", "--card", TEXT, "errors on a card"],
  ["--success", "--background", TEXT, "success text"],
  ["--sidebar-foreground", "--sidebar", TEXT, "Settings and Admin sidebars"],
  [
    "--sidebar-accent-foreground",
    "--sidebar-accent",
    TEXT,
    "their current row",
  ],
  ["--app-nav-ink", "--app-sidebar", TEXT, "conversation rows"],
  ["--app-nav-ink", "--app-hover", TEXT, "a hovered conversation row"],
  ["--app-active-ink", "--app-active", TEXT, "the open conversation"],
  ["--app-dot-ink", "--app-sidebar", TEXT, "Agent and workspace rows"],
  ["--app-dot-ink", "--app-active", TEXT, "the current workspace row"],
  ["--app-new-chat-ink", "--app-sidebar", TEXT, "New chat"],
  ["--app-label", "--app-sidebar", TEXT, "BOTS and RECENT CHATS"],
  ["--app-muted", "--app-sidebar", TEXT, "the signed-in name"],
  ["--app-muted", "--app-pane", TEXT, "Computer for"],
  ["--app-faint", "--app-sidebar", TEXT, "empty sidebar sections"],
  ["--app-tag-ink", "--app-sidebar", TEXT, "Agent name under a conversation"],
  ["--app-crumb", "--app-topbar", TEXT, "breadcrumb"],
  ["--app-crumb-ink", "--app-topbar", TEXT, "current breadcrumb"],
  ["--app-pause-ink", "--app-topbar", TEXT, "Pause"],
  ["--app-persona-ink", "--background", TEXT, "an agent's role on its home"],
  ["--app-text-button", "--background", TEXT, "Edit agent"],
  ["--app-avatar-ink", "--app-avatar", TEXT, "your initials"],
  ["--app-error-ink", "--app-sidebar", TEXT, "sidebar errors"],
  ["--app-user-bubble-ink", "--app-user-bubble", TEXT, "your messages"],
  ["--app-assistant-ink", "--background", TEXT, "an agent's messages"],
  ["--app-icon", "--app-sidebar", ICON, "sidebar icon buttons"],
  ["--app-icon", "--app-topbar", ICON, "the computer toggle"],
  ["--app-icon", "--app-pane", ICON, "closing the computer"],
  ["--app-rail-icon", "--app-rail", ICON, "rail icons"],
  ["--app-toggle-ink", "--app-topbar", ICON, "the sidebar toggle"],
  ["--app-menu-ink", "--app-topbar", ICON, "the phone menu button"],
  ["--app-teal", "--app-sidebar", ICON, "the unread dot"],
];

describe("The app's colours meet WCAG AA", () => {
  test("the measure agrees with WCAG's own examples", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  for (const [theme, values] of Object.entries(themes)) {
    test.each(PAIRS)(
      `${theme}: %s on %s reaches %d:1 (%s)`,
      (foreground, surface, minimum) => {
        const color = values[foreground];
        const ground = values[surface];
        expect(color).toMatch(/^#[0-9a-f]{6}$/i);
        expect(ground).toMatch(/^#[0-9a-f]{6}$/i);
        expect(contrast(color, ground)).toBeGreaterThanOrEqual(minimum);
      },
    );
  }
});

describe("The app respects reduced motion", () => {
  const block = css.match(
    /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?\{[\s\S]*?\})\s*\}/,
  )?.[1];

  test("the frame's chrome and every popup it opens stop moving", () => {
    expect(block).toBeDefined();
    for (const target of [
      "[data-app-chrome]",
      "[data-app-chrome] *",
      '[data-slot="tooltip-content"]',
      '[data-slot="dropdown-menu-content"]',
      '[data-slot="context-menu-content"]',
      '[data-slot="select-content"]',
      '[data-slot="sheet-content"]',
      '[data-slot="sheet-overlay"]',
      '[data-slot="dialog-content"]',
      '[data-slot="dialog-overlay"]',
    ]) {
      expect(block).toContain(target);
    }
    expect(block).toMatch(/animation:\s*none;/);
    expect(block).toMatch(/transition:\s*none;/);
  });
});

describe("The app reaches its pages only through their hooks", () => {
  /*
   * A selector that names one of OpenBot's Tailwind classes (`form.rounded-2xl`, `.sticky.top-0`)
   * breaks without a test failing the day that page is restyled. Pages publish `data-slot` hooks
   * for skins instead; the only class a selector here may name is the theme's own `.dark`.
   */
  test("no selector names a class other than .dark", () => {
    const classes = [...css.matchAll(/[^{}]+\{/g)]
      .map((match) => match[0].slice(0, -1).trim())
      .filter((head) => !head.startsWith("@") && !head.startsWith("--"))
      .flatMap((head) => head.match(/\.[a-zA-Z_][\w-]*/g) ?? [])
      .filter((name) => name !== ".dark");
    expect(classes).toEqual([]);
  });
});
