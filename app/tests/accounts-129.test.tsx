import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * The #129 screens, photographed from the real components in a real Chromium.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_SHOTS=<dir> bun test app/tests/accounts-129.test.tsx
 *
 * WHAT THE PHOTOS HAVE TO PROVE, and what the DOM tests cannot:
 *
 * 1. A renamed plan account draws the name the person saved, with the e-mail as a quieter second
 *    line — the defect the CEO reported as "it doesn't save".
 * 2. The provider list, on open, has xAI without pressing "See all providers".
 * 3. Both fit 1440 and 390 in both themes without scrolling sideways.
 */

const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "accounts-129.fixture.tsx")],
    root: join(import.meta.dir, ".."),
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents:
              "export const markFor = () => null; export const MARK_TILE = 'size-5';",
            loader: "js",
          }));
        },
      },
    ],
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

async function open(
  width: number,
  height: number,
  theme: "light" | "dark",
  hash = "",
): Promise<Page> {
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
  await page.goto(`${ORIGIN}/${hash}`);
  await page.getByText("Contas de IA").waitFor({ timeout: 15_000 });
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

describe.skipIf(!asked)("#129 screens", () => {
  test("the accounts list draws the saved name, and fits every size", async () => {
    for (const theme of ["light", "dark"] as const)
      for (const [label, width, height] of sizes) {
        const page = await open(width, height, theme);
        // The name the person saved, on screen, with the e-mail as the second line.
        await page.getByText("Trabalho").first().waitFor({ timeout: 10_000 });
        expect(await page.getByText("ana@exemplo.com").count()).toBe(1);
        expect(await overflowOf(page)).toBe(0);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `contas-${label}-${theme}.png`),
            fullPage: false,
          });
        }
        await page.close();
      }
  }, 120_000);

  test("the provider list opens with xAI visible, before 'See all providers'", async () => {
    for (const theme of ["light", "dark"] as const)
      for (const [label, width, height] of sizes) {
        const page = await open(width, height, theme, "#add");
        // The featured rows are the ones drawn before anything is pressed.
        await page.getByText("xAI").first().waitFor({ timeout: 10_000 });
        const featured = await page
          .getByText(/ChatGPT|Claude|xAI|Gemini/)
          .count();
        expect(featured).toBeGreaterThanOrEqual(3);
        expect(await overflowOf(page)).toBe(0);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `adicionar-${label}-${theme}.png`),
            fullPage: false,
          });
        }
        await page.close();
      }
  }, 120_000);
});
