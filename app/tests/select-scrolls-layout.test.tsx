import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";

/**
 * #607, from upstream CopilotKit/OpenBot #2484 (MIT): a select whose options don't all fit under it
 * scrolls to every one of them — by its scroll arrow, by the wheel or trackpad, and by the keyboard.
 *
 * The popup held the height cap and `overflow-y-auto`, so the `Select.List` never overflowed: Base UI
 * scrolled the list, the arrow had nothing to scroll, and the popup cut the last option off. The fix
 * keeps the cap on the popup and makes it a clipping column; the list fills it and scrolls.
 *
 * Rendered in a real Chromium because what is cut and what scrolls is the browser's layout to
 * decide. The fixture is the real select with the app's stylesheet, in a short window at 200% zoom.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/select-scrolls-layout.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
setDefaultTimeout(20_000);
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ROOM = 60;
const HEIGHT = 180;

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "select-scrolls-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** Tailwind's build of the classes the popup and the fixture wear, over the app's theme. */
async function stylesheet(): Promise<string> {
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", import.meta.dir),
  );
  const theme = readFileSync(
    new URL("../src/theme.css", import.meta.url),
    "utf8",
  );
  const compiler = await compile(`@import "tailwindcss";\n${theme}`, {
    base: tailwind,
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss" ? join(tailwind, "index.css") : join(base, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  const sources = [
    readFileSync(join(APP, "src", "components", "ui", "select.tsx"), "utf8"),
    readFileSync(
      join(import.meta.dir, "select-scrolls-layout.fixture.tsx"),
      "utf8",
    ),
  ];
  const classes = [
    ...new Set(sources.flatMap((source) => source.split(/[\s"'`{}]+/))),
  ];
  return compiler.build(classes);
}

let browser: Browser;
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  css = await stylesheet();
  const { chromium } = await import("playwright-core");
  try {
    browser = await chromium.launch({ channel: "chromium" });
  } catch {
    browser = await chromium.launch({ headless: true });
  }
});

afterAll(async () => {
  await browser?.close();
});

/** The select 60 px above the bottom of a short window at 200% zoom, open. */
async function opened(alignTrigger = false): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 640, height: HEIGHT },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/select.js"></script></body></html>`,
      });
    if (path === "/select.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  const query = new URLSearchParams({
    room: String(ROOM),
    ...(alignTrigger ? { align: "trigger" } : {}),
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page.addStyleTag({ content: css });
  await page.getByRole("combobox", { name: "Notifications" }).click();
  await page.locator('[data-slot="select-content"]').waitFor();
  await still(page);
  return page;
}

/** Whether `name`'s option lies wholly inside the visible part of the popup. */
function inView(name: string): boolean {
  const popup = document.querySelector(
    '[data-slot="select-content"]',
  ) as HTMLElement;
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((element) => element.textContent === name);
  if (!option) return false;
  const frame = popup.getBoundingClientRect();
  const box = option.getBoundingClientRect();
  const arrows = [
    ...popup.querySelectorAll<HTMLElement>(
      '[data-slot="select-scroll-up-button"], [data-slot="select-scroll-down-button"]',
    ),
  ]
    .filter((arrow) => getComputedStyle(arrow).display !== "none")
    .map((arrow) => arrow.getBoundingClientRect());
  const middle = (box.top + box.bottom) / 2;
  const covered = arrows.some(
    (arrow) => arrow.top <= middle && arrow.bottom >= middle,
  );
  return (
    box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5 && !covered
  );
}

async function showing(page: Page, name: string): Promise<boolean> {
  return page.evaluate(inView, name);
}

async function scrolledTo(page: Page, name: string): Promise<void> {
  await page
    .waitForFunction(inView, name, { timeout: 3_000 })
    .catch(() => undefined);
}

describe.skipIf(!asked)("a select with less room than its options", () => {
  test("is cut off at first, the case that was reported", async () => {
    const page = await opened();
    expect(await showing(page, "Everything")).toBe(true);
    expect(await showing(page, "Nothing")).toBe(false);
    await page.close();
  });

  test("its scroll-down arrow reaches the last option", async () => {
    const page = await opened();
    const arrow = page.locator('[data-slot="select-scroll-down-button"]');
    await arrow.waitFor({ state: "visible", timeout: 3_000 });
    await arrow.hover();
    await scrolledTo(page, "Nothing");
    expect(await showing(page, "Nothing")).toBe(true);
    await page.close();
  });

  test("the wheel reaches the last option, and pressing it chooses it", async () => {
    const page = await opened();
    await page.getByRole("option", { name: "Everything" }).hover();
    await page.mouse.wheel(0, 200);
    await scrolledTo(page, "Nothing");
    expect(await showing(page, "Nothing")).toBe(true);
    await page.getByRole("option", { name: "Nothing" }).click();
    await page.waitForFunction(() => document.body.dataset.chosen);
    expect(await page.evaluate(() => document.body.dataset.chosen)).toBe(
      "nothing",
    );
    await page.close();
  });

  test("the keyboard reaches the last option, shows it, and chooses it", async () => {
    const page = await opened();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await scrolledTo(page, "Nothing");
    expect(await showing(page, "Nothing")).toBe(true);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.dataset.chosen);
    expect(await page.evaluate(() => document.body.dataset.chosen)).toBe(
      "nothing",
    );
    await page.close();
  });

  test("drawn over its control, it still scrolls to the last option", async () => {
    const page = await opened(true);
    await page.getByRole("option", { name: "Everything" }).hover();
    await page.mouse.wheel(0, 200);
    await scrolledTo(page, "Nothing");
    expect(await showing(page, "Nothing")).toBe(true);
    await page.close();
  });

  test("dark mode draws the arrow on the popup's own colour", async () => {
    const page = await opened();
    const colors = await page.evaluate(() => {
      const popup = document.querySelector(
        '[data-slot="select-content"]',
      ) as HTMLElement;
      const arrow = popup.querySelector(
        '[data-slot="select-scroll-down-button"]',
      ) as HTMLElement;
      return [
        getComputedStyle(popup).backgroundColor,
        getComputedStyle(arrow).backgroundColor,
      ];
    });
    expect(colors[1]).toBe(colors[0]);
    await page.close();
  });
});
