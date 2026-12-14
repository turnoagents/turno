import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * #101 A2UI-CHECK: the interface a Bot draws through `render_ui`, in the real conversation, in the
 * three shapes the CEO asked about — a table, a form that submits, and a panel — at 1440 and 390,
 * light and dark, in pt-BR.
 *
 * This is a check, not a test of one behaviour: it walks each surface, records what it found (a
 * defect is anything drawn in English, cut off, or missing), and saves the picture. The report
 * beside it in the delivery quotes what these assertions say.
 *
 *   OPENBOT_APP_BROWSER=1 A2UI_SHOTS=<dir> bun test app/tests/a2ui-check.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.A2UI_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

/** Every file the build produced, by the name its own imports will ask for. */
type Bundled = { entry: string; chunks: Map<string, string> };

async function bundle(): Promise<Bundled> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "a2ui-check.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    /*
     * Recharts is a dynamic import inside the SDK, and Bun's split build refuses to write it next to
     * the entry ("Multiple files share the same output path"). It is left out of the bundle and
     * served as its own module through a browser import map, so the chart draws rather than the data
     * table the SDK falls back to when the import fails — that table is not this check's surface.
     * The catalog's Map loads on demand too; OpenBot omits Map and does not ship it.
     */
    external: ["maplibre-gl"],
    splitting: false,
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          // Both mark modules are Vite's `import.meta.glob` at module scope; Bun.build has no glob,
          // so a page that draws any brand mark would stop on the first one. Neither is under test.
          build.onResolve({ filter: /^@\/lib\/marks(-dark-files)?$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents:
              "export const markFor = () => null; export const markDarkFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  const chunks = new Map<string, string>();
  for (const output of built.outputs) {
    if (output.kind === "entry-point") continue;
    // The page asks for a chunk by the name the entry's own `import()` was rewritten to.
    chunks.set(
      output.path.split("/").pop() ?? output.path,
      await output.text(),
    );
  }
  return { entry: await script.text(), chunks };
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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
let bundled: Bundled;

beforeAll(async () => {
  if (!asked) return;
  bundled = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

async function open(
  surface: string,
  width: number,
  height: number,
  theme: "light" | "dark",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  page.on("console", (m) => {
    const text = m.text();
    if (text.startsWith("CHART-WIDTH") || text.startsWith("OPENBOT-UI-CHART"))
      console.log(text.slice(0, 200));
  });

  page.on("response", (r) => {
    if (r.status() >= 400 && r.url().includes("recharts"))
      console.log("REQ-404:", r.url().slice(0, 140));
  });
  page.on("pageerror", (e) =>
    console.log("PAGE-THROW:", e.message.slice(0, 200)),
  );
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/frame.js"></script></body></html>`,
      });
    if (path === "/frame.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: `${bundled.entry}\n`,
      });
    // A chunk the entry imports by name: Recharts, out of the main bundle until a chart draws.
    if (bundled.chunks.has(path.slice(1)))
      return route.fulfill({
        contentType: "text/javascript",
        body: bundled.chunks.get(path.slice(1)) ?? "",
      });
    if (path === "/api/runtime/info")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          version: "fixture",
          agents: { default: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        }),
      });
    if (path.startsWith("/api/runtime/agent/") && path.endsWith("/run")) {
      const input = route.request().postDataJSON() as {
        threadId?: string;
        runId?: string;
      };
      const threadId = input.threadId ?? "thread";
      const runId = input.runId ?? "run";
      return route.fulfill({
        contentType: "text/event-stream",
        body: [
          `data: ${JSON.stringify({ type: "RUN_STARTED", threadId, runId })}\n\n`,
          `data: ${JSON.stringify({ type: "RUN_FINISHED", threadId, runId, outcome: { type: "success" } })}\n\n`,
        ].join(""),
      });
    }
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  // The case is chosen by the address the page is opened on.
  await page.goto(`${ORIGIN}/?case=${surface}&theme=${theme}`, {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  await page
    .locator("[data-generative-ui-chat-surface] .a2ui-surface [data-a2ui-std]")
    .first()
    .waitFor({ timeout: 15_000 })
    .catch(async () => {
      const body = (await page.locator("body").innerText()).replace(
        /\n+/g,
        " | ",
      );
      throw new Error(`SURFACE NOT DRAWN (${surface}): ${body.slice(0, 700)}`);
    });
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  // CopilotKit's stylesheet first, then the app's, as main.tsx imports them.
  await page.addStyleTag({
    content: readFileSync(
      packageStylesheet("@copilotkit/react-core/v2/styles.css"),
      "utf8",
    ),
  });
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Everything drawn inside the surface, as one string, for the English check. */
async function drawnText(page: Page): Promise<string> {
  /*
   * Only what a person reads. `textContent` also carries the surface's own <style> block, whose
   * custom properties would match a word search for reasons that have nothing to do with the screen.
   */
  return page.$eval("[data-generative-ui-chat-surface]", (frame) => {
    const copy = frame.cloneNode(true) as HTMLElement;
    for (const style of [...copy.querySelectorAll("style")]) style.remove();
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  });
}

/** Anything the interface draws past its own column's right edge. */
async function overflow(page: Page): Promise<string[]> {
  return page.$eval("[data-generative-ui-chat-surface]", (frame) => {
    const box = frame.getBoundingClientRect();
    return [...frame.querySelectorAll("*")]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.right > box.right + 1;
      })
      .map((element) => element.tagName);
  });
}

describe.skipIf(!asked)("#101 the three surfaces an agent draws", () => {
  const shapes = [
    [1440, 1000, "1440"],
    [390, 844, "390"],
  ] as const;
  const themes = ["light", "dark"] as const;

  test("the table draws its columns and rows in Portuguese", async () => {
    const page = await open("tabela", 1440, 1000, "light");
    try {
      const table = page.getByRole("table");
      await table.waitFor({ timeout: 5000 });
      expect(await table.getByText("Ipê").count()).toBe(1);
      expect(await table.getByText("Araucária").count()).toBe(1);
      expect(await table.getByText("Lugares").count()).toBeGreaterThan(0);
      expect(await overflow(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("the form is typed into and leaves with what was typed", async () => {
    const page = await open("form", 1440, 1000, "light");
    try {
      await page.getByLabel("Seu nome").fill("Ana");
      await page.getByLabel("Pessoas").fill("4");
      const requested = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          request.url().includes("/api/runtime/agent/") &&
          request.url().endsWith("/run"),
        { timeout: 10_000 },
      );
      await page.getByRole("button", { name: "Confirmar reserva" }).click();
      const body = (await requested).postDataJSON() as {
        messages?: { role?: string; content?: unknown }[];
        forwardedProps?: {
          copilotkit?: { ui?: { metadata?: { extensions?: unknown } } };
        };
      };
      const lastUser = [...(body.messages ?? [])]
        .reverse()
        .find((message) => message.role === "user");
      const text =
        typeof lastUser?.content === "string"
          ? lastUser.content
          : JSON.stringify(lastUser?.content);
      expect(text).toContain("Ana");
      expect(text).toContain("pessoas: 4");
    } finally {
      await page.close();
    }
  }, 90_000);

  test("the panel draws its figures, its chart and its list", async () => {
    const page = await open("painel", 1440, 1000, "light");
    try {
      // The chart is code-split; its title and legend arrive after the rest of the panel.
      await page
        .locator("[data-generative-ui-chat-surface] .recharts-surface")
        .first()
        .waitFor({ timeout: 15_000 });
      const drawn = await drawnText(page);
      expect(drawn).toContain("Resumo do mês");
      expect(drawn).toContain("R$ 48.200");
      expect(drawn).toContain("Receita por semana");
      expect(drawn).toContain("Faturas em atraso");
      expect(drawn).toContain("Reembolsos a aprovar");
      expect(await overflow(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("a component the catalog does not know becomes a notice, and the rest draws", async () => {
    /*
     * #107. Before the fix this surface drew nothing at all: the SDK refused the one unknown
     * component and took the valid title with it, leaving "Part of this UI couldn't be shown." in
     * English.
     *
     * The notice is the CEO's, through Atlas (15/11): one short sentence in Portuguese, with no
     * component name on screen and no error colour. The name is the model's vocabulary, not the
     * person's, and a small omission must not read like something they have to act on.
     */
    const page = await open("invalido", 1440, 1000, "light");
    try {
      const drawn = await drawnText(page);
      // The valid title still draws: one broken piece no longer takes the surface.
      expect(drawn).toContain("Cartão com defeito");
      // The sentence, in the person's language, and nothing technical.
      expect(drawn).toContain(
        "Uma parte desta resposta não pôde ser mostrada.",
      );
      expect(drawn).not.toContain("NaoExiste");
      expect(drawn).not.toContain("Part of this UI couldn't be shown");
    } finally {
      await page.close();
    }
  }, 90_000);

  test("three broken components draw one notice, not three", async () => {
    /*
     * #107, Atlas 15/11. Each replaced component used to become its own warning, so a reply with
     * three misspelt pieces said the same thing three times. One sentence per surface is what the
     * person needs: that something is missing, not how much of it.
     */
    const page = await open("invalidos", 1440, 1000, "light");
    try {
      const drawn = await drawnText(page);
      const sentence = "Uma parte desta resposta não pôde ser mostrada.";
      expect(drawn.split(sentence).length - 1).toBe(1);
      // The valid title still draws, and no broken name reached the screen.
      expect(drawn).toContain("Três defeitos");
      expect(drawn).not.toContain("NaoExiste");
      expect(drawn).not.toContain("OutroNao");
      expect(drawn).not.toContain("TerceiroNao");
    } finally {
      await page.close();
    }
  }, 90_000);

  test("a surface that is broken end to end shows the notice in its own place", async () => {
    const page = await open("quebrada", 1440, 1000, "light");
    try {
      const drawn = await drawnText(page);
      expect(drawn).toContain(
        "Uma parte desta resposta não pôde ser mostrada.",
      );
      expect(drawn).not.toContain("TambemNao");
      /*
       * No frame around it: CopilotKit draws a bordered box with 12px of padding around every
       * interface, and around a single line of small text that box reads as an empty card. With
       * nothing valid left, the notice takes the surface's place and the frame goes (styles.css).
       */
      const frame = await page.$eval(
        "[data-generative-ui-chat-surface]",
        (el) => {
          const style = getComputedStyle(el);
          return { border: style.borderWidth, padding: style.padding };
        },
      );
      expect(frame.border).toBe("0px");
      expect(frame.padding).toBe("0px");
    } finally {
      await page.close();
    }
  }, 90_000);

  test("a surface with valid content keeps its card around the notice", async () => {
    /*
     * The counterpart of the rule above, measured on what actually draws. This fixture's top
     * component is a Card, and an existing rule already hands the frame over to the Card so there is
     * one box and not two — so the frame's own border is 0 here for that reason, not because of the
     * notice. What matters is that the card is still there around both the title and the sentence,
     * which is the opposite of the empty notification the CEO saw.
     */
    const page = await open("invalido", 1440, 1000, "light");
    try {
      const drawn = await drawnText(page);
      expect(drawn).toContain("Cartão com defeito");
      expect(drawn).toContain(
        "Uma parte desta resposta não pôde ser mostrada.",
      );
      // The Card is drawn as the surface's box, so the content is not floating in the transcript.
      // The app's Card is its own <section> (the SDK's `data-a2ui-card` mark belongs to the standard
      // Card the app replaced), so the box is found by what it holds: the title and the notice.
      const card = await page.$eval(
        "[data-generative-ui-chat-surface]",
        (el) => {
          const section = el.querySelector("section");
          return Boolean(
            section?.textContent?.includes("Cartão com defeito") &&
              section.textContent.includes(
                "Uma parte desta resposta não pôde ser mostrada.",
              ),
          );
        },
      );
      expect(card).toBe(true);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("the value axis is formatted in the person's language", async () => {
    /*
     * #135. The SDK formats a chart's axis with `Intl.NumberFormat("en-US")` written into its bundle
     * (makeFormatter), so a Portuguese screen showed "15K" — or, with no `format` at all, the raw
     * "15000" beside a card saying "R$ 48.200". The patch reads the document's own `lang`, which the
     * app keeps in step with the interface's language.
     *
     * The axis' ticks are read as text in the SVG. What matters is that the grouping is Portuguese: a
     * five-figure number is "15.000", never "15,000", and the compact form is "15 mil", never "15K".
     */
    for (const surface of ["painel", "moeda"] as const) {
      const page = await open(surface, 1440, 1000, "light");
      try {
        // The chart is code-split, so the surface is drawn before Recharts is mounted.
        await page
          .locator("[data-generative-ui-chat-surface] .recharts-surface")
          .first()
          .waitFor({ timeout: 15_000 });
        /*
         * The value axis and the category axis share a class in the SVG, so the categories are
         * dropped by name: what is left is the numbers this patch formats.
         */
        const ticks = (
          await page.$$eval(
            "[data-generative-ui-chat-surface] .recharts-cartesian-axis-tick-value",
            (nodes) => nodes.map((node) => node.textContent?.trim() ?? ""),
          )
        ).filter((tick) => tick && !/^Semana\b/.test(tick));
        expect(ticks.length).toBeGreaterThan(0);
        const drawn = ticks.join(" ");
        // Portuguese day: a full stop between thousands, never a comma.
        expect(drawn).not.toMatch(/\d,\d{3}/);
        // No English compact suffix.
        expect(drawn).not.toMatch(/\dK\b/);
        // And at least one tick actually proves the grouping, so an empty axis cannot pass.
        expect(drawn).toMatch(/\d{1,3}(\.\d{3})+|\d+\s*mil/);
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("a decimal survives the number format too", async () => {
    /*
     * #135, Atlas's second review. `format: "number"` fell into the same `maximumFractionDigits: 0`
     * as the path with no format, so a decimal series was rounded to whole numbers: 0,25 read "0"
     * and 3,7 read "4". The number format now allows up to two decimals, so both survive — and it
     * never rounds a decimal to an integer, which is the failure this asserts against.
     */
    const page = await open("numero", 1440, 1000, "light");
    try {
      // The chart, and the data table drawn with it, arrive with the code-split chunk.
      await page
        .locator("[data-generative-ui-chat-surface] td")
        .first()
        .waitFor({ timeout: 15_000 });
      const cells = await page.$$eval(
        "[data-generative-ui-chat-surface] td",
        (nodes) => nodes.map((node) => node.textContent?.trim() ?? ""),
      );
      expect(cells).toContain("0,25");
      expect(cells).toContain("3,7");
      // Not rounded to integers, which is what the old option did.
      expect(cells).not.toContain("0");
      expect(cells).not.toContain("4");
      // Portuguese decimals: a comma, never a point.
      expect(cells.join(" ")).not.toMatch(/\d\.\d+\b(?<!\d\.\d{3})/);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("a small number keeps its decimals on the axis and in the table", async () => {
    /*
     * #135, Atlas's review. The path with no `format` set `maximumFractionDigits: 0`, so 0,25 came
     * out "0" and 3,7 came out "4" — the figure said one thing and the axis another. With the option
     * gone, the locale's own maximum (three) applies: "0,25" and "3,7".
     *
     * Read in the data table as well as the axis: the same formatter serves the tick, the tooltip and
     * the value labels, and the table is where the exact figure is guaranteed to be drawn.
     */
    const page = await open("decimais", 1440, 1000, "light");
    try {
      // The chart, and the data table drawn with it, arrive with the code-split chunk.
      await page
        .locator("[data-generative-ui-chat-surface] td")
        .first()
        .waitFor({ timeout: 15_000 });
      /*
       * The FIGURES are where the value is read exactly, and they come from the same formatter: with
       * `maximumFractionDigits: 0` they were "0", "1", "4" and "10". The axis is not asserted on its
       * decimals here: Recharts picks whole-number steps for this domain ("0 3 6 9 12"), and the
       * formatter only writes the number it is given — the rounding that mattered was in that option.
       */
      const cells = await page.$$eval(
        "[data-generative-ui-chat-surface] td",
        (nodes) => nodes.map((node) => node.textContent?.trim() ?? ""),
      );
      expect(cells).toContain("0,25");
      expect(cells).toContain("3,7");
      expect(cells).toContain("9,5");
      // The decimals are Portuguese: a comma, never a point.
      expect(cells.join(" ")).not.toMatch(/\d\.\d+\b(?<!\d\.\d{3})/);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("the chart's category labels do not overlap at 390", async () => {
    /*
     * #108. In 390 px the four category labels were drawn on top of each other — "Semana 1Semana
     * 2Semana 3Semana 4" — because the axis is a category axis with one tick per point and no room
     * for four of them at a fixed 12 px. The proof is geometric, on the labels of the category
     * axis alone: the value axis' ticks sit in a column and never share a row with them.
     */
    const page = await open("painel", 390, 844, "light");
    try {
      // Recharts is a lazy import: give the chart a moment to replace its placeholder.
      await page.waitForTimeout(4000);
      /*
       * The category labels are the texts in the lower half of the chart: the value axis' are in a
       * column on the left, and Recharts' own class names do not reach this build.
       */
      const labels = await page.$$eval(
        "[data-generative-ui-chat-surface] svg text",
        (ticks) => {
          const all = ticks
            .map((tick) => ({
              text: tick.textContent ?? "",
              box: tick.getBoundingClientRect(),
            }))
            .filter((label) => label.text.trim() !== "");
          const bottom = Math.max(...all.map((label) => label.box.bottom));
          return all
            .filter((label) => label.box.top >= bottom - 24)
            .sort((a, b) => a.box.left - b.box.left);
        },
      );
      console.log(
        "X-LABELS:",
        JSON.stringify(
          labels.map((l) => ({
            t: l.text,
            l: Math.round(l.box.left),
            r: Math.round(l.box.right),
          })),
        ),
      );
      expect(labels.length).toBeGreaterThan(1);
      /*
       * NOT MERELY TOUCHING, AND NOT SEVEN PIXELS APART EITHER. Unfixed, the four "Semana N" labels
       * ran with a 7 px gap between neighbours — at 12 px type that reads as one word, "Semana
       * 1Semana 2", which is what the Mac pass saw. A label is a word to be read, so the gap has to
       * be a space: at least a third of the label's own height, and never under 12 px. Shortened,
       * the same four sit 25 px apart.
       */
      const gap = (i: number) => labels[i]!.box.left - labels[i - 1]!.box.right;
      const least = Math.min(labels[0]!.box.height, 24);
      for (let i = 1; i < labels.length; i += 1)
        expect(gap(i)).toBeGreaterThanOrEqual(Math.max(12, least / 3));
      // And they are the shortened ones: the whole point of fitting them.
      expect(labels.map((label) => label.text).join(" ")).not.toContain(
        "Semana 1Semana",
      );
    } finally {
      await page.close();
    }
  }, 90_000);

  test("the chart names its series with a word, not the field's key", async () => {
    /*
     * #109. The panel's series is `["receita"]`, and the SDK's legend fell back to the key, so the
     * chart was read "● receita": a field name under a chart a person reads.
     *
     * The app's Chart draws its own legend only with more than one series; with one, the series
     * label appears in the table it keeps for screen readers (and in the visible table the Chart
     * button opens). That label is what this reads.
     */
    const page = await open("painel", 1440, 1000, "light");
    try {
      await page
        .locator("[data-generative-ui-chat-surface] .recharts-surface")
        .first()
        .waitFor({ timeout: 15_000 });
      const headers = await page.$$eval(
        "[data-generative-ui-chat-surface] table thead th",
        (cells) => cells.map((cell) => cell.textContent?.trim() ?? ""),
      );
      // The series' own label is read, and a key is made legible: "receita" draws as "Receita".
      expect(headers).toContain("Receita");
      expect(headers).not.toContain("receita");
    } finally {
      await page.close();
    }
  }, 90_000);

  test.skipIf(!shots)(
    "the surface with a component it cannot draw, at 1440 and 390",
    async () => {
      /*
       * #107, as a picture: the valid title stays and the unknown component is a notice in
       * Portuguese where it stood. This is the surface the Mac pass saw disappear whole.
       *
       * The three cases the CEO asked for (Atlas, 15/11): one broken piece beside valid content,
       * three broken pieces — which must draw ONE sentence — and a surface with nothing valid left.
       */
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const [surface, label] of [
        ["invalido", "invalido"],
        ["invalidos", "invalidos"],
        ["quebrada", "quebrada"],
      ] as const) {
        for (const [width, height, name] of [
          [1440, 1000, "1440"],
          [390, 844, "390"],
        ] as const) {
          for (const theme of ["light", "dark"] as const) {
            const page = await open(surface, width, height, theme);
            try {
              await page.waitForTimeout(400);
              await page.screenshot({
                path: join(
                  shots,
                  `${label}-${name}-${theme === "light" ? "claro" : "escuro"}.png`,
                ),
              });
            } finally {
              await page.close();
            }
          }
        }
      }
    },
    180_000,
  );

  test("no surface has a sentence in English", async () => {
    /*
     * The one check that catches a defect neither the layout nor the draw would: a word the SDK
     * ships and OpenBot never translated. Its own strings ("No rows", "Clear", "Close", "Previous")
     * are English constants inside the bundle — this is where they would show.
     */
    for (const surface of ["tabela", "form", "painel"]) {
      const page = await open(surface, 1440, 1000, "light");
      try {
        const drawn = await drawnText(page);
        const english = ENGLISH_WORDS.filter((word) => drawn.includes(word));
        if (english.length)
          console.log(`A2UI-ENGLISH ${surface}: ${english.join(" | ")}`);
        expect(english).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 180_000);

  /*
   * One test per surface rather than one for all twelve: each page compiles the app's own stylesheet
   * and waits for its fonts, and twelve in a row outlast a loaded machine — the first failure was a
   * `goto` timing out on the fifth page, not anything on the screen.
   */
  // `moeda` is #135's other path: `format: "currency"` with `currency: "BRL"`.
  // `decimais` is the small-number surface from #135: 0,25 and 3,7 must stay decimals.
  for (const surface of [
    "tabela",
    "form",
    "painel",
    "moeda",
    "decimais",
  ] as const) {
    test.skipIf(!shots)(
      `the ${surface} at 1440 and 390, light and dark`,
      async () => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        for (const [width, height, name] of shapes) {
          for (const theme of themes) {
            const page = await open(surface, width, height, theme);
            try {
              await page.evaluate(() =>
                Promise.all(
                  document
                    .getAnimations()
                    .map((animation) =>
                      animation.effect?.getComputedTiming().endTime === Infinity
                        ? animation.cancel()
                        : animation.finish(),
                    ),
                ),
              );
              await page.waitForTimeout(300);
              await page.screenshot({
                path: join(
                  shots,
                  `${surface}-${name}-${theme === "light" ? "claro" : "escuro"}.png`,
                ),
              });
            } finally {
              await page.close();
            }
          }
        }
      },
      180_000,
    );
  }
});

/**
 * The words the SDK draws itself, which OpenBot never passes through `t()`.
 *
 * Kept as a list rather than a heuristic: "Previous" and "Close" are ordinary enough to appear in
 * data, and a false alarm in a report is worse than a missed one here.
 */
const ENGLISH_WORDS = [
  "No rows",
  "Previous image",
  "Next image",
  "Pick a date too",
  "Pick a time too",
  "Filter options",
  "Watch video",
  "Open source",
  "Map places",
  "HTML content",
];
