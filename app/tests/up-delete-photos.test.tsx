import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * UP-DELETE photos: the routine's delete question, the conversation's in Solo, and a file step that
 * did not happen — in pt-BR, 1440 and 390, light and dark.
 *
 *   OPENBOT_APP_BROWSER=1 UP_DELETE_SHOTS=<dir> bun test app/tests/up-delete-photos.test.tsx
 *
 * Drawn from the real components and the app's own stylesheet. What the tests assert is the sentence;
 * these are the pictures a person reads.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.UP_DELETE_SHOTS;
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "up-delete.fixture.tsx")],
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
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return await script.text();
}

/** The file a package's `@import` names, resolved the way the app's own build resolves it. */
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
const tmp = mkdtempSync("/tmp/up-delete-");

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  try {
    browser = await chromium.launch({ channel: "chromium" });
  } catch {
    browser = await chromium.launch({ channel: "chrome" });
  }
}, 120_000);
afterAll(async () => {
  await browser?.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function open(
  width: number,
  height: number,
  theme: "light" | "dark",
  page_: string,
  dialogs = 1,
): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/d.js"></script></body></html>`,
      });
    if (url.pathname === "/d.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?case=${page_}`);
  if (dialogs) {
    await page.getByRole("dialog").first().waitFor({ timeout: 15_000 });
  } else if (page_ === "arquivo") {
    await page.getByText("Não salvou um arquivo").waitFor({ timeout: 15_000 });
  } else {
    await page.getByText("Corujices").first().waitFor({ timeout: 15_000 });
  }
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.waitForTimeout(300);
  return page;
}

describe.skipIf(!asked)("UP-DELETE photos", () => {
  for (const [width, height, name] of [
    [1440, 1000, "1440"],
    [390, 900, "390"],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`the routines and Solo delete questions, ${name} ${theme}`, async () => {
        const suffix = `${name}-${theme === "light" ? "claro" : "escuro"}`;
        mkdirSync(shots ?? tmp, { recursive: true });
        for (const [slug, label, dialogs] of [
          ["rotinas", "lista-rotinas", 0],
          ["routine", "rotina", 1],
          ["solo", "solo", 1],
          ["arquivo", "arquivo-nao-salvo", 0],
        ] as const) {
          const page = await open(width, height, theme, slug, dialogs);
          try {
            expect(await page.getByRole("dialog").count()).toBe(dialogs);
            await page.screenshot({
              path: `${shots ?? tmp}/${dialogs ? "excluir" : ""}${dialogs ? "-" : ""}${label}-${suffix}.png`,
            });
          } finally {
            await page.close();
          }
        }
      }, 120_000);
    }
  }
});
