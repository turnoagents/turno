import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * What drawing a turn costs, measured in a real browser (#671).
 *
 * The conversation is the app's own transcript, bundled from the fixture beside this file with the
 * app's stylesheet, and the page plays the channel: a long history, then a turn of thirty quick
 * steps and an answer being written. The numbers are the browser's own — frames, long tasks,
 * animation frames, commits, layout reads — so a fix can be argued with a before and an after
 * rather than with a feeling.
 *
 * It boots browsers, so it only runs when asked:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/transcript-perf.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const OUT = process.env.PERF_OUT ?? join(tmpdir(), "transcript-perf.json");
const VIEWPORT = { width: 1440, height: 900 };
/** Scripts played on every engine, and in the order the report reads them. */
const SCRIPTS = (process.env.PERF_SCRIPTS ?? "S1,S2,S3,S5,S6").split(
  ",",
) as string[];
/** Engines: the browser, and the Mac app's own webview. */
const ENGINES = (process.env.PERF_ENGINES ?? "chromium,webkit").split(
  ",",
) as string[];
/** How many times each script is played. A difference smaller than the spread between these is noise. */
const REPEAT = Number(process.env.PERF_REPEAT ?? 1);
/** A/B for the scroll-fade: the same page with the mask wanted off, from a stylesheet, not the app. */
const NO_SCROLL_FADE = process.env.PERF_NO_SCROLL_FADE === "1";
/** A bundle built for profiling, which is the only one whose commits React reports. */
const PROFILER = process.env.PERF_PROFILER === "1";
/** The DevTools counter. Apart from the build, so a problem in one does not hide the other. */
const HOOK = PROFILER && process.env.PERF_HOOK !== "0";
/** A directory for one file per run; unset keeps the single summary file. */
const OUT_DIR = process.env.PERF_OUT_DIR;
/** What this batch is: `antes`, `depois`, `ab-sem-fade`, `profiler`. Goes in every file name. */
const TAG = process.env.PERF_TAG ?? "run";

/**
 * WITHOUT THE MASK, IN A STYLESHEET THE HARNESS OWNS.
 *
 * `scroll-fade-b` is a `mask-image` over the scrolling viewport, with a scroll-driven animation on
 * top of it. To measure what it costs, the page is served the same stylesheet with these rules
 * appended: everything the utility sets is put back to what an unmasked element has. It is a test
 * override; the app is untouched.
 */
const NO_SCROLL_FADE_CSS = `
.scroll-fade-b {
  -webkit-mask-image: none !important;
  mask-image: none !important;
  -webkit-mask-composite: add !important;
  mask-composite: add !important;
  -webkit-mask-repeat: repeat !important;
  mask-repeat: repeat !important;
  animation: none !important;
}
`;

type Metrics = {
  frames: { t: number; dt: number; phase: string }[];
  commits: { phase: string; ms: number; at: number }[];
  longTasks: { start: number; duration: number }[];
  shifts: { t: number; value: number; nodes: string[] }[];
  loaf: {
    start: number;
    duration: number;
    blocking: number;
    styleLayout: number;
    scripts: { invoker: string; source: string; duration: number }[];
  }[];
  layoutReads: Record<string, { count: number; ms: number }>;
  scrollWrites: Record<string, number>;
  phases: { phase: string; at: number }[];
  renders: { at: number; phase: string }[];
  rows: number;
  /** React's own commits, and which component ran: a profiling bundle fills these only. */
  profile?: {
    id: string;
    phase: string;
    actual: number;
    base: number;
    at: number;
  }[];
  components?: {
    total: Record<string, number>;
    byPhase: Record<string, Record<string, number>>;
  };
  /** What the scrolling viewport's mask resolved to: the A/B's proof, not its claim. */
  mask?: {
    maskImage: string;
    webkitMaskImage: string;
    animationName: string;
    animationTimeline: string;
  };
};

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "transcript-perf.fixture.tsx")],
    target: "browser",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      ...(PROFILER
        ? { __PERF_PROFILER__: "true", __PERF_HOOK__: HOOK ? "true" : "false" }
        : {}),
    },
    plugins: [
      ...(PROFILER ? [profilingRenderer()] : []),
      {
        name: "no-marks",
        setup(build) {
          const stubs: Record<string, string> = {
            "@/lib/marks": "export const markFor = () => null;",
            "@/lib/marks-dark-files": "export const markDarkFor = () => null;",
          };
          build.onResolve(
            { filter: /^@\/lib\/marks(-dark-files)?$/ },
            (args) => ({
              path: args.path,
              namespace: "stub",
            }),
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path] ?? "export {};",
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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
  const built = compiler.build(classes);
  return NO_SCROLL_FADE ? `${built}\n${NO_SCROLL_FADE_CSS}` : built;
}

/**
 * THE RENDERER THAT REPORTS COMMITS.
 *
 * `react-dom/profiling` is the same renderer with React's `PerformedWork` bookkeeping left in, and
 * it exports `createRoot`; every import of the ordinary renderer is pointed at it so the app and
 * the fixture share one copy. Without this swap the `Profiler` callback never fires and the fiber
 * flags the DevTools counter reads are never written.
 */
function profilingRenderer() {
  const path = Bun.resolveSync("react-dom/profiling", APP);
  return {
    name: "profiling-react-dom",
    setup(build: {
      onResolve: (
        options: { filter: RegExp },
        callback: () => { path: string },
      ) => void;
    }) {
      /*
       * ONLY THE CLIENT ENTRY. `react-dom/profiling` reads `react-dom`'s shared internals
       * (`__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE`) through `require("react-dom")`;
       * pointing that at itself as well makes the internals undefined and the first commit throws.
       * The plain `react-dom` stays, and it is only the small shim with the internals and
       * `createPortal`, not a second renderer.
       */
      build.onResolve({ filter: /^react-dom\/client$/ }, () => ({ path }));
    },
  };
}

let script = "";
let css = "";
let chromium: typeof import("playwright-core").chromium;
let webkit: typeof import("playwright-core").webkit;

function classesOn(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
}

function newPage(browser: Browser): Promise<Page> {
  return browser.newPage({ viewport: VIEWPORT });
}

async function serve(page: Page) {
  page.on("pageerror", (error) =>
    console.error("pageerror:", error, error.stack),
  );
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
}

/** Percentiles of a list of numbers, on the copy that was handed in. */
function percentile(values: number[], share: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const at = Math.min(
    sorted.length - 1,
    Math.max(0, Math.round(share * (sorted.length - 1))),
  );
  return sorted[at] ?? 0;
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits));

/** The numbers the report reads, from what the page recorded. */
function summarize(metrics: Metrics, script: string, engine: string) {
  const frames = metrics.frames;
  const span =
    frames.length > 0 ? (frames.at(-1)?.t ?? 0) - (frames[0]?.t ?? 0) : 0;
  // A frame the browser did not draw because the window was hidden or the tab was parked is not a
  // dropped frame; anything the browser did draw and took too long over is.
  const drawn = frames.filter((item) => item.dt < 250);
  const fps = span > 0 ? (drawn.length / span) * 1000 : 0;
  const dts = drawn.map((item) => item.dt);
  const long = metrics.longTasks;
  const commits = metrics.commits;
  const reads = Object.values(metrics.layoutReads);
  const streamingFrom =
    metrics.phases.find((item) => item.phase === "ferramentas")?.at ?? 0;
  const streamingTo =
    metrics.phases.find((item) => item.phase === "fim")?.at ?? span;
  const during = (from: number, to: number) =>
    metrics.commits.filter((commit) => commit.at >= from && commit.at <= to);

  /*
   * THE WINDOW THE ACCEPTANCE IS ABOUT: from the first tool call to the end of the turn. Everything
   * in it is counted separately, because a slow page opening a long history is not a stuttering
   * reply, and the two would otherwise be added together.
   */
  const window = (from: number, to: number, name: string) => {
    const inside = frames.filter(
      (item) => item.dt < 250 && item.t >= from && item.t <= to,
    );
    const span = (inside.at(-1)?.t ?? from) - (inside[0]?.t ?? from);
    return {
      phase: name,
      seconds: round(Math.max(0, span) / 1000, 2),
      fps: span > 0 ? round((inside.length / span) * 1000) : 0,
      worstFrame: round(Math.max(0, ...inside.map((item) => item.dt))),
      droppedFrames: inside.filter((item) => item.dt > 33.4).length,
      longTasks: long.filter((item) => item.start >= from && item.start <= to)
        .length,
      worstLongTask: round(
        Math.max(
          0,
          ...long
            .filter((item) => item.start >= from && item.start <= to)
            .map((item) => item.duration),
        ),
      ),
      framesOver: inside.filter((item) => item.dt > 16.7).length,
      frames: inside.length,
      loaf: metrics.loaf.filter(
        (item) => item.start >= from && item.start <= to,
      ).length,
      worstLoaf: round(
        Math.max(
          0,
          ...metrics.loaf
            .filter((item) => item.start >= from && item.start <= to)
            .map((item) => item.duration),
        ),
      ),
    };
  };
  const streamFrom =
    metrics.phases.find((item) => item.phase === "ferramentas")?.at ?? 0;
  const streamTo =
    metrics.phases.find((item) => item.phase === "fim")?.at ?? span;

  return {
    engine,
    script,
    rows: metrics.rows,
    stream: window(streamFrom, streamTo, "ferramentas a fim"),
    opening: window(0, streamFrom, "abertura e histórico"),
    seconds: round(span / 1000, 2),
    fps: round(fps),
    frameP95: round(percentile(dts, 0.95)),
    frameP99: round(percentile(dts, 0.99)),
    frameMedian: round(percentile(dts, 0.5)),
    /*
     * FRAMES OVER A FRAME. A 60 Hz screen has 16.7 ms per frame, but the clock rAF reports is not
     * the vsync clock, so an idle page still lands around 17.4 ms here. The count over 16.7 is
     * therefore given as asked, beside the counts over 1.5x and 2x the same budget, which are the
     * ones that separate a stutter from the clock's own jitter.
     */
    framesOver: {
      budget: round(16.7),
      over16_7: dts.filter((dt) => dt > 16.7).length,
      over25: dts.filter((dt) => dt > 25).length,
      over33_4: dts.filter((dt) => dt > 33.4).length,
      drawn: dts.length,
    },
    worstFrame: round(Math.max(0, ...dts)),
    droppedFrames: dts.filter((dt) => dt > 33.4).length,
    longTasks: {
      count: long.length,
      worst: round(Math.max(0, ...long.map((item) => item.duration))),
      total: round(long.reduce((sum, item) => sum + item.duration, 0)),
      over80: long.filter((item) => item.duration > 80).length,
    },
    loaf: {
      count: metrics.loaf.length,
      worst: round(Math.max(0, ...metrics.loaf.map((item) => item.duration))),
      blocking: round(
        metrics.loaf.reduce((sum, item) => sum + item.blocking, 0),
      ),
      styleLayout: round(
        metrics.loaf.reduce((sum, item) => sum + item.styleLayout, 0),
      ),
      top: [...metrics.loaf]
        .sort((left, right) => right.duration - left.duration)
        .slice(0, 3)
        .map((item) => ({
          at: round(item.start),
          duration: round(item.duration),
          blocking: round(item.blocking),
          styleLayout: round(item.styleLayout),
          scripts: item.scripts.slice(0, 3),
        })),
      scripts: (() => {
        const byName = new Map<string, number>();
        for (const entry of metrics.loaf)
          for (const item of entry.scripts) {
            const key = `${item.invoker}:${item.source}`;
            byName.set(key, (byName.get(key) ?? 0) + item.duration);
          }
        return [...byName.entries()]
          .sort((left, right) => right[1] - left[1])
          .slice(0, 6)
          .map(([name, duration]) => ({ name, duration: round(duration) }));
      })(),
    },
    renders: {
      count: metrics.renders.length,
      duringStream: metrics.renders.filter(
        (item) => item.at >= streamingFrom && item.at <= streamingTo,
      ).length,
    },
    commits: {
      count: commits.length,
      total: round(commits.reduce((sum, item) => sum + item.ms, 0)),
      worst: round(Math.max(0, ...commits.map((item) => item.ms))),
      p95: round(
        percentile(
          commits.map((item) => item.ms),
          0.95,
        ),
      ),
      slow: commits
        .filter((item) => item.ms > 16)
        .slice(0, 6)
        .map((item) => ({
          at: round(item.at),
          ms: round(item.ms),
          phase: item.phase,
        })),
      duringStream: {
        count: during(streamingFrom, streamingTo).length,
        total: round(
          during(streamingFrom, streamingTo).reduce(
            (sum, item) => sum + item.ms,
            0,
          ),
        ),
      },
    },
    layoutReads: Object.fromEntries(
      Object.entries(metrics.layoutReads).map(([name, entry]) => [
        name,
        { count: entry.count, ms: round(entry.ms) },
      ]),
    ),
    layoutReadsTotal: {
      count: reads.reduce((sum, entry) => sum + entry.count, 0),
      ms: round(reads.reduce((sum, entry) => sum + entry.ms, 0)),
    },
    scrollWrites: metrics.scrollWrites,
    shifts: {
      count: metrics.shifts.length,
      total: round(
        metrics.shifts.reduce((sum, item) => sum + item.value, 0),
        3,
      ),
      worst: metrics.shifts.slice(0, 3).map((item) => ({
        at: round(item.t),
        value: round(item.value, 3),
        nodes: item.nodes,
      })),
    },
    phases: metrics.phases.map((item) => ({
      phase: item.phase,
      at: round(item.at),
    })),
  };
}

type Summary = ReturnType<typeof summarize>;

const browsers: { engine: string; browser: Browser }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  chromium = playwright.chromium;
  webkit = playwright.webkit;
  // A first pass through a whole turn, to know which classes the stylesheet needs.
  const probe = await chromium.launch({ channel: "chromium" });
  const page = await newPage(probe);
  try {
    await serve(page);
    const classes = new Set<string>();
    await page.goto(`${ORIGIN}/?scenario=S2`);
    await page.waitForFunction(
      () => (window as unknown as { __ready?: boolean }).__ready === true,
    );
    await page.evaluate(async () => {
      const perf = (
        window as unknown as {
          __perf: { run: (name: string) => Promise<unknown> };
        }
      ).__perf;
      await perf.run("S1");
    });
    for (const name of await classesOn(page)) classes.add(name);
    await page.reload();
    await page.waitForFunction(
      () => (window as unknown as { __ready?: boolean }).__ready === true,
    );
    await page.evaluate(async () => {
      const perf = (
        window as unknown as {
          __perf: { run: (name: string) => Promise<unknown> };
        }
      ).__perf;
      await perf.run("S2");
    });
    for (const name of await classesOn(page)) classes.add(name);
    css = await stylesheet([...classes]);
  } finally {
    await page.close();
    await probe.close();
  }
  // Both engines the app runs in: Chromium (the browser) and WebKit (the Mac app's webview).
  for (const [engine, launcher] of [
    ["chromium", chromium],
    ["webkit", webkit],
  ] as const) {
    try {
      browsers.push({ engine, browser: await launcher.launch() });
    } catch (error) {
      console.error(`no ${engine}: ${String(error)}`);
    }
  }
}, 120_000);

afterAll(async () => {
  for (const entry of browsers) await entry.browser?.close();
});

describe.skipIf(!asked)("drawing a turn", () => {
  const results: Summary[] = [];

  for (const engine of ENGINES) {
    for (const name of SCRIPTS) {
      test(`${engine} ${name}`, async () => {
        const running = browsers.find((entry) => entry.engine === engine);
        if (!running) return;
        const page = await newPage(running.browser);
        try {
          await serve(page);
          for (let run = 1; run <= REPEAT; run += 1) {
            /*
             * A FRESH PAGE FOR EVERY RUN. The transcript keeps the conversation it was handed, so
             * playing S2 twice on the same page would start the second pass with the live turn of
             * the first already in its history. A reload is the only honest reset.
             */
            await page.goto(`${ORIGIN}/?scenario=${name}&run=${run}`);
            await page.waitForFunction(
              () =>
                (window as unknown as { __ready?: boolean }).__ready === true,
            );
            const metrics = (await page.evaluate(
              (script) =>
                (
                  window as unknown as {
                    __perf: { run: (name: string) => Promise<Metrics> };
                  }
                ).__perf.run(script),
              name,
            )) as Metrics;
            const summary = { ...summarize(metrics, name, engine), run };
            results.push(summary);
            if (OUT_DIR) {
              const base = join(OUT_DIR, `${TAG}-${engine}-${name}-r${run}`);
              writeFileSync(
                `${base}.json`,
                JSON.stringify(
                  {
                    tag: TAG,
                    engine,
                    script: name,
                    run,
                    summary,
                    // The raw frames, so any cut over a frame can be counted again later.
                    frames: metrics.frames,
                    phases: metrics.phases,
                    commits: metrics.commits,
                    profile: metrics.profile ?? [],
                    components: metrics.components ?? {},
                    // The computed mask of the scrolling viewport: the A/B's proof.
                    mask: metrics.mask ?? null,
                    raw: (metrics as unknown as { raw?: unknown }).raw ?? null,
                  },
                  null,
                  2,
                ),
              );
            } else {
              writeFileSync(OUT, JSON.stringify(results, null, 2));
            }
            console.log(
              JSON.stringify({
                tag: TAG,
                engine,
                script: name,
                run,
                fps: summary.fps,
                worst: summary.worstFrame,
                p95: summary.frameP95,
                over16_7: summary.framesOver.over16_7,
                over33_4: summary.framesOver.over33_4,
                commits: summary.commits.total,
                rows: summary.rows,
                mask: (metrics.mask?.maskImage ?? "").slice(0, 40),
              }),
            );
          }
          expect(results.length).toBeGreaterThan(0);
        } finally {
          await page.close();
        }
      }, 120_000);
    }
  }
});
