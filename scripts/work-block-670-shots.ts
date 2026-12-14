#!/usr/bin/env bun
/**
 * #670 — the work block during and after a turn: 1440 and 390, light and dark, pt and en.
 *
 * The app is the real `ChatTranscript` and work block, bundled from the fixture beside the app
 * tests and served with the app's own stylesheet. The live phrase changes every 120 ms in the
 * fixture; the sequence of frames shows the line holding each phrase for its window.
 *
 *   bun scripts/work-block-670-shots.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";

const root = join(import.meta.dir, "..");
const app = join(root, "app");
const out = join(
  root,
  "..",
  "..",
  "turno",
  "entregas",
  "2026-12-02",
  "670-prisma",
  "capturas",
);
mkdirSync(out, { recursive: true });

const ORIGIN = "http://openbot.test";
const STATES = ["running", "finished", "loading", "long"] as const;
type State = (typeof STATES)[number];
const SIZES = [
  { label: "1440", width: 1440, height: 900 },
  { label: "390", width: 390, height: 844 },
] as const;
const THEMES = ["claro", "escuro"] as const;
type Theme = (typeof THEMES)[number];
const LANGS = ["pt", "en"] as const;
type Lang = (typeof LANGS)[number];

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(app, "tests", "work-block-670.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks(-dark-files)?$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents:
              "export const markFor = () => null;\nexport const markDarkFor = () => null;",
            loader: "js",
          }));
          build.onResolve(
            { filter: /^@\/lib\/copilot\/gallery-registry$/ },
            () => ({ path: "gallery", namespace: "no-gallery" }),
          );
          build.onLoad({ filter: /.*/, namespace: "no-gallery" }, () => ({
            contents:
              "export const GALLERY_COMPONENTS = [];\nexport const RENDERABLE_NAMES = new Set();\nexport function galleryComponent() { return undefined; }\nexport function galleryManifest() { return []; }",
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
    join(app, "node_modules", name),
    join(root, "node_modules", name),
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
  const { compile } = (await import(
    join(app, "node_modules", "tailwindcss", "dist", "lib.mjs")
  )) as {
    compile: (
      css: string,
      options: {
        base: string;
        loadStylesheet: (
          id: string,
          base: string,
        ) => Promise<{ path: string; base: string; content: string }>;
      },
    ) => Promise<{ build: (classes: string[]) => Promise<string> }>;
  };
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", app));
  const entry = join(app, "src", "styles.css");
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

async function classesOn(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const classes = new Set<string>();
    for (const element of document.querySelectorAll("*")) {
      for (const name of element.classList) classes.add(name);
    }
    return [...classes];
  });
}

let script = "";
let css = "";
let browser: Browser;

function pageHtml(): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`;
}

async function load(page: Page): Promise<void> {
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({ contentType: "text/html", body: pageHtml() });
    if (path === "/transcript.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: script,
      });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __set?: unknown }).__set === "function",
  );
}

async function open(): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await load(page);
  return page;
}

async function setState(page: Page, state: State, lang: Lang, theme: Theme) {
  await page.evaluate(
    ({ state, lang, theme }) => {
      (
        window as unknown as {
          __set: (state: string, lang: string, theme: string) => void;
        }
      ).__set(state, lang === "pt" ? "pt-BR" : "en", theme);
    },
    { state, lang, theme },
  );
  await page.waitForTimeout(130);
}

async function openBlock(page: Page) {
  const header = page.locator('[data-slot="work-block"] button').first();
  if ((await header.count()) === 0) throw new Error("no work block");
  await header.click();
  await page.waitForTimeout(260);
}

async function capture(page: Page, path: string) {
  await page.screenshot({ path, fullPage: false });
}

async function main() {
  script = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });

  // One fresh page per state, to collect the classes Tailwind must build.
  const classes = new Set<string>();
  for (const state of STATES) {
    const probe = await open();
    for (const name of await classesOn(probe)) classes.add(name);
    await setState(probe, state, "pt", "claro");
    if (state === "finished") await openBlock(probe);
    for (const name of await classesOn(probe)) classes.add(name);
    await probe.close();
  }
  css = await stylesheet([...classes]);

  for (const state of STATES) {
    for (const size of SIZES) {
      for (const theme of THEMES) {
        for (const lang of LANGS) {
          const page = await open();
          await page.setViewportSize({
            width: size.width,
            height: size.height,
          });
          await setState(page, state, lang, theme);
          // The final answer is paced onto the screen; give it time to finish before the shot.
          if (state === "finished") await page.waitForTimeout(1_400);
          await capture(
            page,
            join(out, `${state}-${size.label}-${theme}-${lang}.png`),
          );
          if (state === "finished") {
            await openBlock(page);
            await capture(
              page,
              join(out, `finished-open-${size.label}-${theme}-${lang}.png`),
            );
          }
          await page.close();
          console.log(`${state}-${size.label}-${theme}-${lang}.png`);
        }
      }
    }
  }

  // A short sequence of the live line: the fixture changes its phrase every 120 ms, so the frames
  // show the same phrase holding instead of flashing each one.
  for (const [size, theme, lang] of [
    [SIZES[0], "claro", "pt"],
    [SIZES[1], "escuro", "en"],
  ] as const) {
    const page = await open();
    await page.setViewportSize({ width: size.width, height: size.height });
    await setState(page, "running", lang, theme);
    for (let frame = 0; frame < 6; frame++) {
      await page.waitForTimeout(120);
      await capture(
        page,
        join(
          out,
          `running-frame-${frame + 1}-${size.label}-${theme}-${lang}.png`,
        ),
      );
    }
    await page.close();
  }

  writeFileSync(
    join(out, "LEIA-ME.txt"),
    [
      "Capturas do #670, geradas por scripts/work-block-670-shots.ts.",
      "running-*: o turno em andamento, com a linha viva e o contador de passos.",
      "finished-*: o turno terminado; finished-open-*: o mesmo bloco aberto.",
      "long-*: um turno longo (25 comandos + 25 raciocínios) com a mensagem da pessoa e a resposta final fora do bloco.",
      "loading-*: o aviso de mensagens anteriores acima do selo do dia, sem sobreposição.",
      "running-frame-*: seis quadros do mesmo turno, 120 ms entre eles, para mostrar a linha estável.",
      "Tamanhos 1440 e 390, claro e escuro, pt e en.",
    ].join("\n"),
  );
  await browser.close();
}

await main();
