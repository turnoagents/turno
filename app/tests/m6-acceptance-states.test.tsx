import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * M6 acceptance, screen states: the Hermes run line and the approval card at the two sizes the
 * team checks (1440 light, 390 dark). Rendered in a real Chromium from the real components and the
 * app's own Tailwind stylesheet, so a label that wraps off the card or a theme that does not apply
 * is visible here.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/m6-acceptance-states.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the two screenshots.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "m6-acceptance-states.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** Where `@import "<package>[/<file>]"` lands, by the package's export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let browser: Browser;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  try {
    browser = await chromium.launch({ channel: "chromium" });
  } catch {
    // A local check where the CI browser revision is not installed; Chrome is the same engine.
    browser = await chromium.launch({ channel: "chrome" });
  }
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

async function open(
  width: number,
  height: number,
  theme: "light" | "dark",
): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/m6.js"></script></body></html>`,
      });
    if (url.pathname === "/m6.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.getByText("Approve a command?").waitFor({ timeout: 8000 });
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  return page;
}

type Metrics = {
  overflow: number;
  backgroundLuminance: number;
  colourLuminance: number;
  statuses: (string | null)[];
};

/** The computed colours arrive in oklch; a one-pixel canvas turns them into sRGB. */
function measure(page: Page): Promise<Metrics> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const main = document.querySelector("main");
    const style = main ? getComputedStyle(main) : null;
    const luminance = (colour: string): number => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) return Number.NaN;
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    return {
      overflow:
        Math.max(root.scrollWidth, document.body.scrollWidth) -
        root.clientWidth,
      backgroundLuminance: luminance(style?.backgroundColor ?? ""),
      colourLuminance: luminance(style?.color ?? ""),
      statuses: [...document.querySelectorAll("[data-run-status]")].map(
        (element) => element.getAttribute("data-run-status"),
      ),
    };
  });
}

describe.skipIf(!asked)("M6 acceptance screen states", () => {
  test("1440 light: the waiting line, the card and no sideways scroll", async () => {
    const page = await open(1440, 900, "light");
    try {
      const metrics = await measure(page);
      expect(metrics.statuses).toEqual([
        "waiting_approval",
        "completed",
        "failed",
      ]);
      expect(metrics.overflow).toBeLessThanOrEqual(1);
      expect(metrics.backgroundLuminance).toBeGreaterThan(0.8);
      expect(metrics.colourLuminance).toBeLessThan(0.4);
      expect(
        await page.getByText("Waiting for your approval").isVisible(),
      ).toBe(true);
      expect(
        await page.getByRole("button", { name: "Review" }).isVisible(),
      ).toBe(true);
      expect(await page.getByText("Approve a command?").isVisible()).toBe(true);
      expect(
        await page.getByText("Allow once", { exact: true }).first().isVisible(),
      ).toBe(true);
      expect(
        await page.getByText("Deny", { exact: true }).first().isVisible(),
      ).toBe(true);
      expect(await page.getByText("Done").isVisible()).toBe(true);
      expect(await page.getByText("Failed").isVisible()).toBe(true);
      expect(
        await page.getByRole("button", { name: "Try again" }).isVisible(),
      ).toBe(true);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, "estado-1440-light.png") });
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  test("390 dark: the same states fit the column and the theme applies", async () => {
    const page = await open(390, 844, "dark");
    try {
      const metrics = await measure(page);
      expect(metrics.statuses).toEqual([
        "waiting_approval",
        "completed",
        "failed",
      ]);
      expect(metrics.overflow).toBeLessThanOrEqual(1);
      expect(metrics.backgroundLuminance).toBeLessThan(0.2);
      expect(metrics.colourLuminance).toBeGreaterThan(0.7);
      expect(
        await page.getByText("Waiting for your approval").isVisible(),
      ).toBe(true);
      expect(
        await page.getByRole("button", { name: "Review" }).isVisible(),
      ).toBe(true);
      expect(
        await page.getByText("Allow once", { exact: true }).first().isVisible(),
      ).toBe(true);
      expect(
        await page.getByText("Deny", { exact: true }).first().isVisible(),
      ).toBe(true);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, "estado-390-dark.png") });
      }
    } finally {
      await page.close();
    }
  }, 60_000);
});
