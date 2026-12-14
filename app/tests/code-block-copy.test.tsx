import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * Copy sits BELOW a code block, outside the box, in a real browser (#469).
 *
 * The CEO's rule: the Copy button never goes inside the block or over the code. Before this, the
 * stylesheet rode the actions row up into a band at the top of the block (`margin-top: -2.25rem`),
 * which put the button over the code's first line in a block with no language, because there the
 * band and the code start at the same place.
 *
 * Checked in the app's own stylesheet, light and dark, at a laptop's width and a phone's: the copy
 * button is outside the block's box, below it and to the right, and it overlaps no code.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/code-block-copy.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each cell is saved as code-block-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "code-block-copy.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        /*
         * `@/lib/marks` is Vite's `import.meta.glob` (the vendor marks a source's site shows). Bun
         * has no such function, so it resolves to nothing here: the transcript draws coarse marks,
         * and the code block under test is unaffected.
         */
        name: "no-marks",
        setup(build) {
          /*
           * ONE NAMESPACE PER STUB, and each load filter names its own: a catch-all on a shared
           * namespace answers the first module asked for and the rest arrive empty.
           */
          const stubs: [name: string, filter: RegExp, contents: string][] = [
            ["marks", /^@\/lib\/marks$/, "export const markFor = () => null;"],
            [
              "marks-dark",
              /^@\/lib\/marks-dark-files$/,
              "export const markDarkFor = () => null;",
            ],
            [
              "gallery",
              /^@\/lib\/copilot\/gallery-registry$/,
              "export const galleryComponent = () => undefined; export const GALLERY_COMPONENTS = []; export const galleryManifest = () => []; export const RENDERABLE_NAMES = new Set();",
            ],
          ];
          for (const [name, filter, contents] of stubs) {
            build.onResolve({ filter }, () => ({
              path: name,
              namespace: name,
            }));
            build.onLoad({ filter: /.*/, namespace: name }, () => ({
              contents,
              loader: "js",
            }));
          }
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return await script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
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

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

async function open(
  engine: string,
  theme: "light" | "dark",
  lang: "pt" | "en",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/block.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    /*
     * The chat asks its runtime who it is before it draws anything. A 404 there leaves the provider
     * retrying for ever and the page never finishes loading, so it answers an empty runtime.
     */
    if (path.startsWith("/api/"))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ agents: {}, version: "1" }),
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="${lang === "pt" ? "pt-BR" : "en"}" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/block.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page
    .locator('[data-streamdown="code-block"]')
    .first()
    .waitFor({ timeout: 20_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/**
 * Each code block, where its copy button is, and whether the two overlap.
 *
 * THE FRAME IS THE BODY, not the outer `code-block` (#469): the outer element is a wrapper with no
 * border and no ground of its own, holding the language as a caption, the frame with the code, and
 * the actions row below. "Inside the block" therefore means inside the frame — the box a person sees.
 */
function blocks(page: Page) {
  return page.evaluate(() => {
    const boxes = [
      ...document.querySelectorAll('[data-streamdown="code-block"]'),
    ];
    return boxes.map((block) => {
      const frame = block.querySelector('[data-streamdown="code-block-body"]');
      const frameBox = frame?.getBoundingClientRect() ?? null;
      const button = block.querySelector(
        '[data-streamdown="code-block-copy-button"]',
      ) as HTMLElement | null;
      const buttonBox = button?.getBoundingClientRect() ?? null;
      /** The painted frame, which is what a person sees as "the block". */
      const box = frameBox ?? (block.getBoundingClientRect() as DOMRect);
      const overlaps =
        buttonBox && frameBox
          ? !(
              buttonBox.bottom <= frameBox.top ||
              buttonBox.top >= frameBox.bottom ||
              buttonBox.right <= frameBox.left ||
              buttonBox.left >= frameBox.right
            )
          : null;
      return {
        language: block.getAttribute("data-language") ?? "",
        frame: {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
        },
        button: buttonBox
          ? {
              top: buttonBox.top,
              bottom: buttonBox.bottom,
              left: buttonBox.left,
              right: buttonBox.right,
            }
          : null,
        /** Inside the frame a person sees: over the code, or beside it. */
        insideBlock:
          buttonBox !== null &&
          buttonBox.top >= box.top - 0.5 &&
          buttonBox.bottom <= box.bottom + 0.5 &&
          buttonBox.left >= box.left - 0.5 &&
          buttonBox.right <= box.right + 0.5,
        /** Below the frame, clear of its bottom border. */
        belowBlock: buttonBox !== null && buttonBox.top >= box.bottom - 0.5,
        /** Against the frame's right edge, within a pixel or two. */
        rightAligned:
          buttonBox !== null && Math.abs(buttonBox.right - box.right) <= 2,
        overlaps,
        /** The caption above the frame, which names the language and nothing else. */
        headerHeight:
          block
            .querySelector('[data-streamdown="code-block-header"]')
            ?.getBoundingClientRect().height ?? 0,
        /** The frame's own border, which must be visible: 1px, solid, on both themes. */
        frameBorder: frame ? getComputedStyle(frame).borderTopWidth : "0px",
        /**
         * Where the frame's four edges fall, so a fractional one is caught here rather than in a
         * screenshot. A border on 966.3px paints only the 0.3 that falls inside the box, which is how
         * the right edge once disappeared at 1440 while 390 looked right (#469 review).
         */
        edges: box
          ? {
              left: box.left,
              right: box.right,
              width: box.width,
              // The computed width, which is what the rounding rule writes: "598px", never "598.3px".
              cssWidth: frame ? getComputedStyle(frame).width : "",
            }
          : null,
      };
    });
  });
}

describe.skipIf(!asked)("a code block's Copy", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const lang of ["pt", "en"] as const)
        for (const window of [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ])
          test(`sits below and outside the block, in ${engine}, ${theme}, ${lang}, ${window.width}px`, async () => {
            const page = await open(engine, theme, lang, window);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `code-block-${engine}-${theme}-${lang}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
              }
              const drawn = await blocks(page);
              // Three blocks: with a language, without one, and a long line that scrolls.
              expect(drawn.length).toBe(3);
              for (const block of drawn) {
                expect(block.button).not.toBeNull();
                // Outside the box, not over the code, and against the block's right edge.
                expect(block.insideBlock).toBe(false);
                expect(block.belowBlock).toBe(true);
                expect(block.overlaps).toBe(false);
                expect(block.rightAligned).toBe(true);
              }
              // A block with no language has no caption at all: not an empty strip over the code.
              const withoutLanguage = drawn.find(
                (block) => block.language === "",
              );
              expect(withoutLanguage?.headerHeight ?? 0).toBe(0);
              // A block with one names it, above the frame.
              const withLanguage = drawn.find((block) => block.language !== "");
              expect(withLanguage?.headerHeight ?? 0).toBeGreaterThan(0);
              // One visible frame per block, and the same one in both themes.
              for (const block of drawn) {
                expect(block.frameBorder).toBe("1px");
                /*
                 * A WHOLE-PIXEL WIDTH, so the right border is painted (#469 review). A box whose edge
                 * lands on 966.3px draws its 1px border from 966.3 to 967.3, and only the third that
                 * falls inside the box reaches the screen: the right edge looked missing at 1440 while
                 * 390, on a whole pixel, looked right. The stylesheet rounds the width down to a whole
                 * pixel (`round(down, 100%, 1px)`), and this is the measure that proves it: a width of
                 * 598.28 would mean the rule is gone and the edge is half-drawn again.
                 */
                expect(Number.isInteger(block.edges?.width)).toBe(true);
                expect(block.edges?.cssWidth).toMatch(/^\d+px$/);
              }
            } finally {
              await page.close();
            }
          }, 90_000);
});
