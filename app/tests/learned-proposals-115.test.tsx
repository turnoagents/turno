import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * "O que aprendi com você" with pending proposals, photographed from the real component.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_SHOTS=<dir> bun test app/tests/learned-proposals-115.test.tsx
 *
 * WHAT THE PHOTOS HAVE TO SHOW, beyond what the DOM test proves: a proposal a Bot made is visible on
 * the settings page, the text is folded behind a disclosure, Approve and Reject are reachable, and it
 * fits 1440 and 390 in both themes without scrolling sideways.
 */

const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "learned-proposals-115.fixture.tsx")],
    target: "browser",
    root: join(import.meta.dir, ".."),
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  // `text()` is a Promise on this Bun version; awaiting it is the difference between a page and a
  // blank one, and the failure looks like a Playwright timeout rather than a build error.
  return await script.text();
}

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
    browser = await chromium.launch({ channel: "chrome" });
  }
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number, theme: "light" | "dark") {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"></head><body class="bg-background"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
      });
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByText("Relatório semanal").waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.waitForTimeout(500);
  return page;
}

function overflowOf(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      0,
    ),
  );
}

const sizes: Array<[string, number, number]> = [
  ["1440", 1440, 900],
  ["390", 390, 844],
];

describe.skipIf(!asked)("#115 fatia 2: the proposal screen", () => {
  test("a pending proposal is visible, decidable, and fits every size", async () => {
    for (const theme of ["light", "dark"] as const)
      for (const [label, width, height] of sizes) {
        const page = await open(width, height, theme);
        // Both pending proposals, and neither of the approved one.
        await page.getByText("Relatório semanal").waitFor({ timeout: 10_000 });
        await page.getByText("Resumo de reunião").waitFor({ timeout: 5_000 });
        expect(await page.getByText("Ata de reunião").count()).toBe(0);
        // The decision is on the photo, per proposal.
        expect(await page.getByText("Aprovar").count()).toBe(2);
        expect(await page.getByText("Rejeitar").count()).toBe(2);
        expect(await overflowOf(page)).toBe(0);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `aprendi-${label}-${theme}.png`),
            fullPage: false,
          });
        }
        await page.close();
      }
  }, 120_000);

  test("the proposal's text opens when the disclosure is pressed", async () => {
    const page = await open(1440, 900, "dark");
    await page.getByText("Ver o que ele propõe").first().click();
    await page
      .getByText(/Compare com a semana anterior/)
      .waitFor({ timeout: 5_000 });
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({
        path: join(shots, "aprendi-1440-dark-aberto.png"),
        fullPage: false,
      });
    }
    await page.close();
  }, 120_000);
});
