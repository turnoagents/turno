#!/usr/bin/env bun
/**
 * #664 — the block's file link and the person's preview: 1440 and 390, light and dark, pt and en,
 * with the Mac menu open.
 *
 * The app is the real transcript, work block and file preview, bundled from the fixture beside the
 * app tests and served with the app's own stylesheet. Only the server is a fixture.
 *
 *   bun scripts/host-file-664-shots.ts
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
  "664-prisma",
  "capturas",
);
mkdirSync(out, { recursive: true });

const ORIGIN = "http://openbot.test";
const STATES = ["read", "edit", "write", "outside", "deleted"] as const;
type State = (typeof STATES)[number];
const PANEL_STATES: readonly State[] = ["read", "edit", "write", "deleted"];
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
    entrypoints: [join(app, "tests", "host-file-664.fixture.tsx")],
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
  await page.waitForTimeout(120);
}

async function openBlock(page: Page) {
  await page.locator('[data-slot="work-block"] button').first().click();
  await page.waitForTimeout(260);
}

async function openFile(page: Page) {
  const link = page.locator(
    'button[aria-label^="Open file"], button[aria-label^="Abrir arquivo"]',
  );
  if ((await link.count()) === 0)
    throw new Error("no host file link in the work block");
  await link.first().click();
  await page.waitForTimeout(320);
}

async function openContextMenu(page: Page) {
  const link = page.locator(
    'button[aria-label^="Open file"], button[aria-label^="Abrir arquivo"]',
  );
  if ((await link.count()) === 0)
    throw new Error("no host file link for the context menu");
  await link.first().click({ button: "right" });
  await page.waitForTimeout(160);
}

async function openMenu(page: Page) {
  const trigger = page.locator(
    'button[aria-label="File actions"], button[aria-label="Ações do arquivo"]',
  );
  if ((await trigger.count()) === 0) throw new Error("no file actions menu");
  await trigger.first().click();
  await page.waitForTimeout(160);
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
    await openBlock(probe);
    if (PANEL_STATES.includes(state)) {
      await openFile(probe);
      await openMenu(probe);
      for (const name of await classesOn(probe)) classes.add(name);
      await probe.keyboard.press("Escape");
    }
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
          await openBlock(page);
          if (PANEL_STATES.includes(state)) {
            if (state === "read") {
              await capture(
                page,
                join(out, `read-link-${size.label}-${theme}-${lang}.png`),
              );
              await openContextMenu(page);
              await capture(
                page,
                join(
                  out,
                  `context-menu-read-${size.label}-${theme}-${lang}.png`,
                ),
              );
              await page.keyboard.press("Escape");
            }
            await openFile(page);
            if (state === "deleted" || state === "edit") {
              // The menu would cover the short "not found" notice or the +N count; show those first.
              await capture(
                page,
                join(out, `link-${state}-${size.label}-${theme}-${lang}.png`),
              );
              await openMenu(page);
              await capture(
                page,
                join(out, `menu-${state}-${size.label}-${theme}-${lang}.png`),
              );
            } else {
              await openMenu(page);
              await capture(
                page,
                join(out, `link-${state}-${size.label}-${theme}-${lang}.png`),
              );
            }
          } else {
            await capture(
              page,
              join(out, `link-${state}-${size.label}-${theme}-${lang}.png`),
            );
          }
          await page.close();
          console.log(`link-${state}-${size.label}-${theme}-${lang}.png`);
        }
      }
    }
  }

  writeFileSync(
    join(out, "LEIA-ME.txt"),
    [
      "Capturas do #664, geradas por scripts/host-file-664-shots.ts.",
      "link-<estado>-<largura>-<tema>-<lingua>.png: o bloco aberto e, nos estados com prévia,",
      "o painel de arquivo com o menu de ações do Mac aberto.",
      "read-link-*: o bloco aberto antes de abrir a prévia, com o nome do arquivo como link.",
      "context-menu-read-*: o menu do botão direito sobre esse link, com as ações do Mac.",
      "menu-deleted-*: o mesmo painel de arquivo apagado, com o menu de ações aberto.",
      "menu-edit-*: o mesmo painel de edição, com o menu aberto (o link-edit mostra o +N).",
      "Estados: read, edit, write, outside (sem link) e deleted (não encontrado).",
    ].join("\n"),
  );
  await browser.close();
}

await main();
