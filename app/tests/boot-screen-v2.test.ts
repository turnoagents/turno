import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";

/**
 * THE OPENING, THE RECONNECTING AND THE FAILURE BEFORE REACT (#719).
 *
 * `app/index.html` draws the Figma v2 opening, then "Reconectando ao Turno…" at 10 s and
 * "Não deu para abrir o Turno" at 30 s when the app's code does not draw. The visible proof is the
 * pair of screenshots in the delivery; this file pins the shape and the timers.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/boot-screen-v2.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const APP = join(import.meta.dir, "..");
const HTML = readFileSync(join(APP, "index.html"), "utf8");
const ENTRY = '<script type="module" src="/src/main.tsx"></script>';

function withoutEntry(script: string): string {
  if (!HTML.includes(ENTRY))
    throw new Error("index.html lost its entry script");
  return HTML.replace(ENTRY, `<script type="module" src="${script}"></script>`);
}

describe("the v2 boot screen, as index.html writes it", () => {
  test("the three views and the six Iris agents are there", () => {
    expect(HTML).toContain('id="turno-boot"');
    expect(HTML).toContain('class="boot-view boot-loading"');
    expect(HTML).toContain('class="boot-view boot-reconnecting"');
    expect(HTML).toContain('class="boot-view boot-failed"');
    expect(HTML.match(/class="boot-agent"/g)?.length).toBe(6);
    expect(HTML).toContain("boot-symbol-lg");
    expect(HTML).toContain("boot-symbol-md");
  });

  test("the texts exist in both languages", () => {
    for (const text of [
      "Abrindo o Turno…",
      "Opening Turno…",
      "Reconectando ao Turno…",
      "Reconnecting to Turno…",
      "Não deu para abrir o Turno",
      "Couldn't open Turno",
      "O computador que roda o Turno não respondeu.",
      "The computer running Turno didn't respond.",
      "Tentar agora",
      "Try now",
      "Tentar de novo",
      "Try again",
      "Ver detalhes",
      "View details",
    ])
      expect(HTML).toContain(text);
  });

  test("the timers are 300 ms, 10 s and 30 s", () => {
    expect(HTML).toContain("}, 300);");
    expect(HTML).toContain("}, 10000);");
    expect(HTML).toContain("}, 30000);");
    expect(HTML).toContain('showState("reconnecting"');
    expect(HTML).toContain('showState("failed"');
    expect(HTML).toContain("prefers-reduced-motion: reduce");
    // The frame does not balance the lines (#713 review).
    expect(HTML).not.toContain("text-wrap");
  });
});

let server: ReturnType<typeof Bun.serve> | null = null;
let browser: Browser | null = null;
let loads = 0;

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/fake.js") {
        const mode = url.searchParams.get("mode") ?? "draw";
        if (mode === "fail") return new Response("no", { status: 404 });
        if (mode === "hang")
          return new Response("await new Promise(() => {});", {
            headers: { "content-type": "text/javascript" },
          });
        return new Response(
          `document.getElementById("root").innerHTML = '<main data-app>up</main>';`,
          { headers: { "content-type": "text/javascript" } },
        );
      }
      loads += 1;
      return new Response(
        withoutEntry(`/fake.js?mode=${url.searchParams.get("mode") ?? "draw"}`),
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

async function open(
  options: { locale?: string; reduced?: boolean } = {},
): Promise<Page> {
  if (!browser) throw new Error("browser test not started");
  return browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: options.locale ?? "pt-BR",
    reducedMotion: options.reduced ? "reduce" : "no-preference",
  });
}

describe.skipIf(!asked)("the v2 boot screen in Chromium", () => {
  test("nothing before 300 ms; reconnecting at 10 s; failed at 30 s", async () => {
    const page = await open();
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server?.port}/?mode=hang`);
    await page.clock.fastForward(250);
    expect(await page.locator("#turno-boot").getAttribute("data-visible")).toBe(
      "false",
    );
    await page.clock.fastForward(100);
    expect(await page.locator("#turno-boot").getAttribute("data-visible")).toBe(
      "true",
    );
    await expect(page.getByText("Abrindo o Turno…").isVisible()).resolves.toBe(
      true,
    );
    await page.clock.fastForward(10_000);
    await expect(
      page.getByRole("heading", { name: "Reconectando ao Turno…" }).isVisible(),
    ).resolves.toBe(true);
    await page.clock.fastForward(20_000);
    await expect(
      page
        .getByRole("heading", { name: "Não deu para abrir o Turno" })
        .isVisible(),
    ).resolves.toBe(true);
    await page.close();
  });

  test("Try again reloads the page, and a drawn app takes the screen away", async () => {
    const before = loads;
    const page = await open();
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server?.port}/?mode=hang`);
    await page.clock.fastForward(30_000);
    await page.getByRole("button", { name: "Tentar de novo" }).click();
    await Bun.sleep(500);
    expect(loads).toBeGreaterThan(before);
    await page.close();

    const drawn = await open();
    await drawn.clock.install();
    await drawn.goto(`http://127.0.0.1:${server?.port}/?mode=draw`);
    await drawn.clock.runFor(500);
    expect(await drawn.locator("#turno-boot").count()).toBe(0);
    await drawn.close();
  });

  test("English follows ?lang=en, and reduced motion draws everything at once", async () => {
    const page = await open({ locale: "en-US", reduced: true });
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server?.port}/?mode=hang&lang=en`);
    await page.clock.fastForward(350);
    await expect(page.getByText("Opening Turno…").isVisible()).resolves.toBe(
      true,
    );
    const first = await page
      .locator(".boot-agent")
      .first()
      .evaluate((el) => getComputedStyle(el).opacity);
    expect(first).toBe("1");
    await page.close();
  });
});
