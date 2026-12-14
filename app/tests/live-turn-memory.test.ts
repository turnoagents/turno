import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Browser, CDPSession, Page } from "playwright-core";

/*
 * WHAT FOLLOWING A LONG TURN ALLOCATES A STEP, BEFORE AND AFTER #3343, measured the way the PR
 * measured it: V8's sampling heap profiler in Chromium, every object counted whether it was
 * collected or not, while the page follows a turn of steps shaped as the soak's.
 *
 * The page (`live-turn-memory.fixture.ts`) does what the conversation does at every event: it holds
 * the agent's messages through `holdLiveWindow`, copies what the agent holds (the SDK's copy), then
 * draws every item and reads every step's details (the transcript's draw). With `?mode=before` it
 * draws what the agent holds, as the page did before the port; with `?mode=after` it draws the
 * settled steps in front of it.
 *
 *   OPENBOT_APP_BROWSER=1 BENCH_MODE=after bun test app/tests/live-turn-memory.test.ts
 *
 * Runs the mode named by `BENCH_MODE` (default `after`), `BENCH_STEPS` steps (default 300).
 * Chromium only, for the profiler. Not part of the default suite: the bounds are far from either
 * number, and the point is to print the pair.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const mode = process.env.BENCH_MODE === "before" ? "before" : "after";
const STEPS = Number(process.env.BENCH_STEPS ?? 300);

/** WHAT FOLLOWING ONE STEP MAY ALLOCATE, AFTER: 8 MiB, garbage included. */
const AFTER_STEP_BYTES = 8 * 1024 ** 2;

type AllocationNode = {
  selfSize: number;
  children: AllocationNode[];
};

function allocated(profile: { head: AllocationNode }): number {
  let bytes = 0;
  const walk = (node: AllocationNode) => {
    bytes += node.selfSize;
    for (const child of node.children) walk(child);
  };
  walk(profile.head);
  return bytes;
}

const mib = (bytes: number) => (bytes / 1024 ** 2).toFixed(1);

let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser | undefined;
let script = "";
let port = 0;
const origin = () => `http://127.0.0.1:${port}`;

beforeAll(async () => {
  if (!asked) return;
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "live-turn-memory.fixture.ts")],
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
        },
      },
      {
        name: "no-gallery",
        setup(build) {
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
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/")
        return new Response(
          '<!doctype html><html><body><script type="module" src="/bench.js"></script></body></html>',
          { headers: { "content-type": "text/html" } },
        );
      if (url.pathname === "/bench.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      return new Response("not found", { status: 404 });
    },
  });
  port = server.port ?? 0;
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

async function measured(page: Page, devtools: CDPSession) {
  await page.goto(`${origin()}/?mode=${mode}&steps=${STEPS}`);
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __start?: unknown }).__start ===
      "function",
    { timeout: 60_000 },
  );
  await devtools.send("HeapProfiler.startSampling", {
    samplingInterval: 64 * 1024,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const started = Date.now();
  await page.evaluate(() =>
    (window as unknown as { __start: () => Promise<void> }).__start(),
  );
  await page.waitForFunction(
    () => (window as unknown as { __done?: boolean }).__done === true,
    { timeout: 600_000 },
  );
  const elapsed = Date.now() - started;
  const { profile } = (await devtools.send("HeapProfiler.stopSampling")) as {
    profile: { head: AllocationNode };
  };
  const bench = (await page.evaluate(
    () => (window as unknown as { __bench: unknown }).__bench,
  )) as {
    mode: string;
    steps: number;
    ms: number;
    held: number;
    drawn: number;
  };
  return { bytes: allocated(profile), elapsed, bench };
}

describe.skipIf(!asked)("following a long turn, what a step allocates", () => {
  test(`${mode}: a step of a ${STEPS}-step turn`, async () => {
    if (!browser) throw new Error("no browser");
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    page.on("pageerror", (error) =>
      console.error(`page: ${String(error).slice(0, 400)}`),
    );
    const devtools = await page.context().newCDPSession(page);
    try {
      const { bytes, elapsed, bench } = await measured(page, devtools);
      const per = bytes / Math.max(bench.steps, 1);
      console.log(
        `#3343 ${bench.mode}: ${bench.steps} steps in ${Math.round(elapsed / 1000)} s (page says ${bench.ms} ms), allocated ${mib(bytes)} MiB in all, ${mib(per)} MiB a step; the agent held ${bench.held} messages, the screen drew ${bench.drawn}`,
      );
      expect(bench.steps).toBe(STEPS);
      if (mode === "after") expect(per).toBeLessThan(AFTER_STEP_BYTES);
    } finally {
      await page.close().catch(() => {});
      await devtools.detach().catch(() => {});
    }
  }, 600_000);
});
