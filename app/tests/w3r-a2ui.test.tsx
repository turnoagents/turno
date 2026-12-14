import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * W3r acceptance, the drawn interface: a table and an interactive form a Hermes Bot asked for
 * through `render_ui`, at the two screen widths the team checks (1440 and 390), light and dark.
 *
 * The surface is real, drawn by CopilotKit's renderer from `PRODUCT_UI` inside the app's own
 * transcript, with CopilotKit's stylesheet and the app's Tailwind stylesheet in the order
 * `main.tsx` imports them. A form field that does not fit or a table that overflows is visible
 * here.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/w3r-a2ui.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the four screenshots.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "w3r-a2ui.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The catalog's Map loads it on demand; OpenBot omits Map and does not ship it.
    external: ["maplibre-gl"],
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
  return script.text();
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
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
});

async function open(
  width: number,
  height: number,
  theme: "light" | "dark",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR" class="${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/frame.js"></script></body></html>`,
      });
    if (path === "/frame.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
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
  await page.goto(ORIGIN);
  await page
    .locator("[data-generative-ui-chat-surface] .a2ui-surface [data-a2ui-std]")
    .first()
    .waitFor({ timeout: 8000 });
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

describe.skipIf(!asked)("the W3r interface a Hermes agent draws", () => {
  test("draws the table and the form a person can type into", async () => {
    const page = await open(1440, 1000, "light");
    try {
      const table = page.getByRole("table");
      await table.waitFor({ timeout: 4000 });
      expect(await table.getByText("Ipê").count()).toBe(1);
      expect(await table.getByText("Araucária").count()).toBe(1);

      const name = page.getByLabel("Seu nome");
      await name.fill("Ana");
      expect(await name.inputValue()).toBe("Ana");
      expect(await page.getByLabel("Pessoas").inputValue()).toBe("2");
      await page
        .getByRole("button", { name: "Confirmar reserva" })
        .waitFor({ timeout: 2000 });

      // Nothing the interface draws sticks out of the conversation's column.
      const overflow = await page.$eval(
        "[data-generative-ui-chat-surface]",
        (frame) => {
          const box = frame.getBoundingClientRect();
          return [...frame.querySelectorAll("*")]
            .filter((element) => {
              const rect = element.getBoundingClientRect();
              return rect.width > 0 && rect.right > box.right + 1;
            })
            .map((element) => element.tagName);
        },
      );
      expect(overflow).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a filled form leaves for the runtime with the typed values", async () => {
    const page = await open(1440, 1000, "light");
    try {
      await page.getByLabel("Seu nome").fill("Ana");
      await page.getByLabel("Pessoas").fill("4");
      const requested = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          request.url().includes("/api/runtime/agent/") &&
          request.url().endsWith("/run"),
        { timeout: 8000 },
      );
      await page.getByRole("button", { name: "Confirmar reserva" }).click();
      const body = (await requested).postDataJSON() as {
        messages?: { role?: string; content?: unknown }[];
        forwardedProps?: {
          copilotkit?: {
            ui?: {
              metadata?: {
                extensions?: { copilotkit_action?: unknown };
              };
            };
          };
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

      // CopilotKit carries the structured action in the generative UI envelope, which the server
      // lifts to `forwardedProps.a2uiAction` before the Hermes bridge reads it.
      expect(
        body.forwardedProps?.copilotkit?.ui?.metadata?.extensions
          ?.copilotkit_action,
      ).toMatchObject({
        version: "1.0",
        action: {
          name: "submit",
          surfaceId: "reserva",
          context: { nome: "Ana", pessoas: 4 },
        },
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  test.skipIf(!shots)(
    "screenshots at 1440 and 390, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const [width, height] of [
        [1440, 1000],
        [390, 844],
      ] as const) {
        for (const theme of ["light", "dark"] as const) {
          const page = await open(width, height, theme);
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
            await page.screenshot({
              path: join(shots, `w3r-${width}-${theme}.png`),
            });
          } finally {
            await page.close();
          }
        }
      }
    },
    120_000,
  );
});
