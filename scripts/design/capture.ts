/**
 * Captures the generated screen at the frame's own size (390 × 844), light and dark.
 *
 *   bun scripts/design/capture.ts [--url http://127.0.0.1:4981/] [--out <dir>]
 *
 * Uses the repository's `playwright-core` and the Chromium already in the machine's cache — no new
 * dependency, no browser download.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const here = import.meta.dir;
const repo = join(here, "..", "..");

function argument(name: string, fallback: string): string {
  const index = Bun.argv.indexOf(name);
  return index === -1 ? fallback : (Bun.argv[index + 1] ?? fallback);
}

const url = argument("--url", "http://127.0.0.1:4981/");
const out = argument("--out", join(repo, "brutos", "capturas"));

mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
});

for (const theme of ["light", "dark"] as const) {
  await page.goto(`${url}?theme=${theme}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const file = join(out, `tarefas-390-${theme}.png`);
  await page.screenshot({ path: file });
  console.log(file);
}

// Geometry the report quotes, measured in the browser and not guessed from the tree.
const boxes = await page.evaluate(() => {
  const pick = (selector: string) => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { w: Math.round(rect.width), h: Math.round(rect.height) };
  };
  const root = document.querySelector("#root > div > div");
  const rootRect = root?.getBoundingClientRect();
  return {
    screen: rootRect
      ? { w: Math.round(rootRect.width), h: Math.round(rootRect.height) }
      : null,
    scrollWidth: root ? root.scrollWidth : null,
    buttons: [...document.querySelectorAll("button")].map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        text: button.textContent?.trim() ?? "",
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      };
    }),
    inputs: [...document.querySelectorAll("input")].map((input) => {
      const rect = input.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    }),
    badges: [...document.querySelectorAll("[data-slot=badge]")].map((badge) => {
      const rect = badge.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    }),
    card: pick("[data-slot=card]"),
    horizontalOverflow: document.documentElement.scrollWidth > 390,
  };
});

console.log(JSON.stringify(boxes, null, 2));
await browser.close();
