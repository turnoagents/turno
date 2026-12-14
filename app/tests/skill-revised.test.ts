import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * SKILL-AUTO acceptance: the revision line and the comparison, drawn from the real components in a
 * real Chromium, at the sizes the team checks.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_SHOTS=<dir> bun test app/tests/skill-revised.test.ts
 *
 * What this proves that the DOM test cannot: the line reads as a quiet line beside a Bot's answer,
 * the actions appear on hover without moving anything, and the comparison fits 1440 and 390 in both
 * themes with its diff lines tinted and nothing scrolling sideways.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "skill-revised.fixture.tsx")],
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
  return script.text();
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
): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/rev.js"></script></body></html>`,
      });
    if (url.pathname === "/rev.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByText("Habilidade revisada").waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.waitForTimeout(400);
  return page;
}

function overflowOf(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      Math.max(
        document.documentElement.scrollWidth,
        document.body.scrollWidth,
      ) - document.documentElement.clientWidth,
  );
}

describe.skipIf(!asked)("SKILL-AUTO revision line", () => {
  for (const [width, height, name] of [
    [1440, 900, "1440"],
    [390, 844, "390"],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`the line and its comparison at ${name} ${theme}`, async () => {
        const page = await open(width, height, theme);
        try {
          const suffix = `${name}-${theme === "light" ? "claro" : "escuro"}`;
          expect(await overflowOf(page)).toBeLessThanOrEqual(1);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({ path: join(shots, `linha-${suffix}.png`) });
          }
          // The actions appear on hover and nothing moves.
          const row = page.getByTestId("skill-revised-ciclo-de-entrega");
          const before = await row.boundingBox();
          await row.hover();
          await page.waitForTimeout(250);
          const after = await row.boundingBox();
          expect(Math.round(after?.height ?? 0)).toBe(
            Math.round(before?.height ?? 0),
          );
          if (shots)
            await page.screenshot({
              path: join(shots, `linha-hover-${suffix}.png`),
            });
          await page.getByRole("button", { name: "Ver o que mudou" }).click();
          await page
            .getByText("O que mudou em Ciclo de entrega")
            .waitFor({ timeout: 15_000 });
          await page.waitForTimeout(400);
          /*
           * The dialog is portalled in after the first stylesheet was built from the classes on
           * screen, so its own classes are compiled now — otherwise the photo is of an unstyled box.
           */
          const dialogClasses = await page.evaluate(() => [
            ...new Set(
              [...document.querySelectorAll("[class]")].flatMap((element) => [
                ...element.classList,
              ]),
            ),
          ]);
          await page.addStyleTag({ content: await stylesheet(dialogClasses) });
          await page.waitForTimeout(400);
          expect(
            await page
              .getByText("4. Publique e avise o canal do time.", {
                exact: true,
              })
              .count(),
          ).toBeGreaterThan(0);
          expect(await overflowOf(page)).toBeLessThanOrEqual(1);
          if (shots)
            await page.screenshot({
              path: join(shots, `comparacao-${suffix}.png`),
            });
        } finally {
          await page.close();
        }
      }, 120_000);
    }
  }
});
