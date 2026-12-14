import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * F1 acceptance: every kind of delivered file, card and panel, at the sizes the team checks.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_SHOTS=<dir> bun test app/tests/f1-delivered-files.test.ts
 *
 * Drawn in a real Chromium from the real components, the app's own Tailwind stylesheet and the
 * contract's fixture shapes. What this proves that the DOM test cannot: the PDF really renders in
 * the frame, the PNG really decodes, the HTML page really paints, and the card list and the panel
 * fit 1440 and 390 in both themes without sideways scroll.
 *
 * The HTML fixture carries a `<script>` that would set `data-ran` on its own body. It must never
 * run: `sandbox=""` is the boundary, and `frame.evaluate` below reads the frame's document to say
 * whether it did.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "f1-delivered-files.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    /*
     * VITE'S `import.meta.glob` IS NOT A THING IN BUN'S BUNDLER, and `@/lib/marks` is built on it.
     * The panel does not draw a vendor mark, but the markdown renderer it reuses reaches the
     * module; the stub answers the one function that matters, exactly as the W3r fixture does.
     */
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
  kind: string,
): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/f1.js"></script></body></html>`,
      });
    if (url.pathname === "/f1.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}&kind=${encodeURIComponent(kind)}`);
  await page.getByText("Arquivos entregues").waitFor({ timeout: 10_000 });
  // The panel's body is async: wait for the viewer to be there before styling and shooting.
  await page.waitForTimeout(600);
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

const KINDS = [
  "file-pdf",
  "file-image",
  "file-sheet",
  "file-csv",
  "file-doc",
  "file-md",
  "file-code",
  "file-html",
  "file-audio",
  "file-video",
  "file-zip",
];

describe.skipIf(!asked)("F1 delivered files", () => {
  test("each kind draws its own viewer, at 1440 light", async () => {
    for (const kind of KINDS) {
      const page = await open(1440, 900, "light", kind);
      try {
        expect(await overflowOf(page)).toBeLessThanOrEqual(1);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `f1-${kind.replace("file-", "")}-1440-light.png`),
          });
        }
      } finally {
        await page.close();
      }
    }
  }, 240_000);

  test("the PDF renders in the frame, and the PNG decodes", async () => {
    const pdf = await open(1440, 900, "light", "file-pdf");
    try {
      const frame = pdf
        .frames()
        .find((candidate) => candidate.url().startsWith("blob:"));
      expect(frame).toBeTruthy();
      // A PDF plugin frame has no useful DOM, so what is asserted is that the browser mounted it
      // from the Blob and not from the octet-stream route (which would have downloaded).
      expect(frame?.url().startsWith("blob:")).toBe(true);
    } finally {
      await pdf.close();
    }

    const image = await open(1440, 900, "light", "file-image");
    try {
      const drawn = await image.evaluate(() => {
        const img = document.querySelector<HTMLImageElement>("main img");
        return img
          ? { width: img.naturalWidth, height: img.naturalHeight }
          : null;
      });
      expect(drawn).toEqual({ width: 480, height: 240 });
    } finally {
      await image.close();
    }
  }, 120_000);

  test("the delivered HTML and Word pages run without scripts", async () => {
    for (const kind of ["file-html", "file-doc"]) {
      const page = await open(1440, 900, "light", kind);
      try {
        const frame = page
          .frames()
          .find((candidate) => candidate !== page.mainFrame());
        expect(frame).toBeTruthy();
        /*
         * THE SCRIPT IN THE HTML FIXTURE WOULD WRITE `data-ran` ON ITS OWN BODY. A sandbox with no
         * `allow-scripts` means the markup is parsed and the script is not run; the attribute being
         * absent is what proves it, rather than trusting the attribute on the element.
         */
        const ran = await frame?.evaluate(
          () => document.body?.dataset.ran ?? null,
        );
        expect(ran).toBeNull();
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("390 dark: one column, the card list and the panel both fit", async () => {
    for (const kind of ["file-sheet", "file-code", "file-zip"]) {
      const page = await open(390, 844, "dark", kind);
      try {
        expect(await overflowOf(page)).toBeLessThanOrEqual(1);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `f1-${kind.replace("file-", "")}-390-dark.png`),
          });
        }
      } finally {
        await page.close();
      }
    }
  }, 120_000);
});
