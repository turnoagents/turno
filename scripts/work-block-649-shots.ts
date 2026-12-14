#!/usr/bin/env bun
/**
 * #649 — the work block's pictures: 1440 and 390, light and dark, pt and en, each state, side by
 * side with the Figma frame, and three frames of the opening movement.
 *
 * The app is the real transcript, bundled from the fixture beside the app tests and served with the
 * app's own stylesheet compiled by Tailwind. No server is needed: the conversation is the fixture's.
 *
 *   bun scripts/work-block-649-shots.ts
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
  "649-prisma",
  "capturas",
);
const figma = join(
  root,
  "..",
  "..",
  "turno",
  "entregas",
  "2026-12-02",
  "649-bloco-de-trabalho",
  "capturas",
);
mkdirSync(out, { recursive: true });

const ORIGIN = "http://openbot.test";
const STATES = [
  "working-closed",
  "working-open",
  "finished-closed",
  "finished-open",
] as const;
type State = (typeof STATES)[number];
const LANGS = ["pt", "en"] as const;
type Lang = (typeof LANGS)[number];
const THEMES = ["claro", "escuro"] as const;
type Theme = (typeof THEMES)[number];
const SIZES = [
  { label: "1440", width: 1440, height: 900 },
  { label: "390", width: 390, height: 844 },
] as const;

const FIGMA: Record<State, string> = {
  "working-closed": "trabalhando-fechado-390-escuro-en.png",
  "working-open": "trabalhando-aberto-390-claro-en.png",
  "finished-closed": "terminou-fechado-390-claro-en.png",
  "finished-open": "terminou-aberto-1440-escuro-en.png",
};

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(app, "tests", "work-block-649.fixture.tsx")],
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
  page.on("pageerror", (error) => console.error("pageerror:", error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("console:", message.text());
  });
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
  await page.waitForTimeout(120);
}

async function openBlock(page: Page) {
  const header = page.locator('[data-slot="work-block"] button').first();
  await header.click();
  await page.mouse.move(1, 1);
  await page.waitForTimeout(260);
}

async function capture(page: Page, path: string) {
  await page.screenshot({ path, fullPage: false });
}

function dataUrl(path: string): string {
  return `data:image/png;base64,${readFileSync(path).toString("base64")}`;
}

async function comparison(
  page: Page,
  appShot: string,
  reference: string,
  path: string,
  label: string,
) {
  const html = `<!doctype html><html><head><style>
    body { margin: 0; background: #f2f2f0; font-family: Inter, system-ui, sans-serif; color: #333641; }
    .wrap { display: flex; gap: 24px; padding: 24px; align-items: flex-start; }
    figure { margin: 0; display: flex; flex-direction: column; gap: 10px; }
    figcaption { font-size: 13px; font-weight: 600; letter-spacing: .01em; }
    img { display: block; height: 760px; width: auto; border: 1px solid #d8d8d4; background: #fff; }
    .app img { height: 760px; }
  </style></head><body><div class="wrap">
    <figure class="app"><figcaption>Turno · ${label}</figcaption><img src="${dataUrl(appShot)}"></figure>
    <figure><figcaption>Figma · referência</figcaption><img src="${dataUrl(join(figma, reference))}"></figure>
  </div></body></html>`;
  await page.setViewportSize({ width: 1500, height: 860 });
  await page.setContent(html, { waitUntil: "load" });
  await page.screenshot({ path, fullPage: true });
}

async function main() {
  script = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });

  // A first pass through every state, to know which classes the stylesheet needs.
  const probe = await open();
  const classes = new Set<string>(await classesOn(probe));
  for (const state of STATES) {
    await setState(probe, state, "pt", "claro");
    for (const name of await classesOn(probe)) classes.add(name);
  }
  await probe.close();
  css = await stylesheet([...classes]);

  const appShots: {
    state: State;
    size: string;
    theme: Theme;
    lang: Lang;
    path: string;
  }[] = [];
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
          if (state.endsWith("open")) await openBlock(page);
          const name = `${state}-${size.label}-${theme}-${lang}.png`;
          const path = join(out, name);
          await capture(page, path);
          appShots.push({ state, size: size.label, theme, lang, path });
          await page.close();
          console.log(name);
        }
      }
    }
  }

  // Side by side with the Figma frame of the same state.
  const composite = await browser.newPage();
  for (const shot of appShots) {
    const reference =
      shot.state === "finished-open" && shot.size === "390"
        ? "terminou-aberto-390-escuro-pt.png"
        : FIGMA[shot.state];
    const name = `comparacao-${shot.state}-${shot.size}-${shot.theme}-${shot.lang}.png`;
    await comparison(
      composite,
      shot.path,
      reference,
      join(out, name),
      `${shot.state} · ${shot.size} · ${shot.theme} · ${shot.lang}`,
    );
    console.log(name);
  }
  await composite.close();

  // Three frames of the movement, paused at 0, half and the end: the screenshots themselves take
  // longer than the 220 ms transition, so the page's own animations are paused at the exact times.
  const moving = await open();
  await moving.setViewportSize({ width: 1440, height: 900 });
  await setState(moving, "finished-closed", "pt", "claro");
  await moving.evaluate(() => {
    const button = document.querySelector(
      '[data-slot="work-block"] button',
    ) as HTMLElement | null;
    button?.click();
  });
  await moving.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const freeze = (time: number) =>
    moving.evaluate((at) => {
      for (const animation of document.getAnimations()) {
        const timing = animation.effect?.getTiming();
        if (!timing || timing.iterations === Number.POSITIVE_INFINITY) continue;
        if (typeof timing.duration !== "number") continue;
        const target = animation.effect?.target;
        if (
          !(target instanceof Element) ||
          target.closest('[data-slot="work-block"]') === null
        )
          continue;
        try {
          animation.pause();
          animation.currentTime = at;
        } catch {
          // A progress-based animation (a percentage timeline) has no absolute time to set.
        }
      }
    }, time);
  await freeze(0);
  await capture(moving, join(out, "movimento-0-fechado.png"));
  await freeze(110);
  await capture(moving, join(out, "movimento-1-meio.png"));
  await freeze(220);
  await capture(moving, join(out, "movimento-2-aberto.png"));
  await moving.close();

  // The same opening with reduced motion: the switch is instant.
  const reduced = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const reducedPage = await reduced.newPage();
  await load(reducedPage);
  await setState(reducedPage, "finished-closed", "pt", "claro");
  await reducedPage.locator('[data-slot="work-block"] button').first().click();
  await reducedPage.waitForTimeout(60);
  await capture(reducedPage, join(out, "movimento-reduced-motion.png"));
  await reduced.close();

  // What the script itself wrote, so a reader can tell the pictures from the app.
  writeFileSync(
    join(out, "LEIA-ME.txt"),
    [
      "Capturas do #649, geradas por scripts/work-block-649-shots.ts.",
      "Cada comparacao-* tem o app à esquerda e o quadro do Figma correspondente à direita.",
      "movimento-0/1/2 são o abrir do bloco em 0, ~90 e ~270 ms.",
      "movimento-reduced-motion é o mesmo abrir com prefers-reduced-motion: reduce.",
    ].join("\n"),
  );

  await browser.close();
}

await main();
