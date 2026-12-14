#!/usr/bin/env bun
/**
 * Runs one browser harness in WebKit, with an iPhone profile.
 *
 * A harness is a page module under `app/tests/browser/` that publishes
 * `window.__remoteResult = { done, ok, steps, userAgent, standalone }`, with one `step` per case so
 * a failure names itself. This file bundles it with `bun build`, serves it from a throwaway port on
 * loopback, drives it in WebKit, and prints every step.
 *
 * It exists so a harness is a file, not a procedure: adding one is writing the page, and running it
 * is passing its path.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devices, type Page, webkit } from "playwright-core";

export type HarnessResult = {
  done: boolean;
  ok: boolean;
  steps: { name: string; ok: boolean; detail?: string; ms?: number }[];
  userAgent: string;
  standalone: boolean;
};

export async function runHarness(
  harness: string,
  title: string,
  query = "",
  /**
   * Optional live control while the page runs: the phone e2e approves, pauses or revokes through
   * the computer's routes here, then asks the page to prove what it can still reach.
   */
  drive?: (page: Page) => Promise<void>,
  /** Long frame-level suites need more than the two minutes a UI check uses. */
  timeoutMs = 120_000,
): Promise<boolean> {
  const root = join(import.meta.dir, "..");
  const work = mkdtempSync(join(tmpdir(), "turno-harness-"));

  const built = Bun.spawnSync(
    [
      "bun",
      "build",
      join(root, "app/tests/browser", harness),
      "--outfile",
      join(work, "harness.js"),
      "--target=browser",
      "--format=esm",
    ],
    { cwd: root, stderr: "pipe", stdout: "pipe" },
  );
  if (built.exitCode !== 0) {
    console.error(`bun build failed for ${harness}:`);
    console.error(new TextDecoder().decode(built.stderr));
    return false;
  }

  const html = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script type="module" src="/harness.js"></script>`;

  const server = Bun.serve({
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/harness.js")
        return new Response(Bun.file(join(work, "harness.js")), {
          headers: { "content-type": "text/javascript" },
        });
      return new Response(html, { headers: { "content-type": "text/html" } });
    },
  });

  const browser = await webkit.launch({ headless: true });
  const version = browser.version();
  const context = await browser.newContext({ ...devices["iPhone 13"] });
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await page.goto(`http://127.0.0.1:${server.port}/${query}`, {
    waitUntil: "load",
  });

  if (drive) {
    try {
      await drive(page);
    } catch (error) {
      console.error(
        `  drive: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  let result: HarnessResult | undefined;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      result = (await page.evaluate(
        () =>
          (window as unknown as { __remoteResult?: unknown }).__remoteResult,
      )) as HarnessResult | undefined;
    } catch {
      break;
    }
    if (result?.done) break;
    await Bun.sleep(100);
  }

  await browser.close();
  server.stop(true);

  console.log(`\n# ${title}`);
  console.log(`WebKit ${version}`);
  console.log(`user agent: ${result?.userAgent ?? "(no result)"}`);
  if (!result) {
    console.error("The page produced no result.");
    for (const error of consoleErrors) console.error(`  console: ${error}`);
    return false;
  }
  let passed = 0;
  for (const entry of result.steps) {
    if (entry.ok) passed += 1;
    console.log(
      `${entry.ok ? "ok  " : "FAIL"} ${entry.name} (${entry.ms ?? 0} ms)${
        entry.detail ? ` — ${entry.detail}` : ""
      }`,
    );
  }
  console.log(`${passed}/${result.steps.length} steps passed`);
  for (const error of consoleErrors) console.log(`  console: ${error}`);
  return result.ok;
}
