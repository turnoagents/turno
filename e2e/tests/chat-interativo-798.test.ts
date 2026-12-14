import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/*
 * #798 on the mounted app, with the app's real CSS: the Playground gallery draws the same chart,
 * table and explorer components the chat draws. Hover a bar, open the table, read the explorer.
 */
const OUT = process.env.CHAT_OUT ?? "/tmp/chat-798";
const BASE = e2eConfig.baseURL;

test("#798: gráfico, tabela e simulador no app montado", async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const errors: string[] = [];
  const log: string[] = [];
  try {
    for (const scheme of ["light", "dark"] as const) {
      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        const ctx = await browser.newContext({
          viewport: { width: w, height: h },
          colorScheme: scheme,
        });
        await ctx.addInitScript((value) => {
          window.localStorage.setItem("openbot-theme", value);
          window.localStorage.setItem("openbot.locale", "pt-BR");
        }, scheme);
        const page = await ctx.newPage();
        page.on("pageerror", (e) => errors.push(String(e)));
        await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
        await page.goto(`${BASE}/admin/playground`, {
          waitUntil: "domcontentloaded",
        });
        const bar = page.locator(".recharts-bar-rectangle").first();
        await bar.waitFor({ timeout: 60_000 });
        await page.waitForTimeout(800);
        const tag = `${w}-${scheme}`;
        await bar.scrollIntoViewIfNeeded();
        await bar.hover();
        await page.waitForTimeout(400);
        const chart = page.locator(".recharts-wrapper").first();
        await chart.screenshot({ path: `${OUT}/grafico-dica-${tag}.png` });
        const tableButton = page
          .getByRole("button", { name: "Tabela" })
          .first();
        await tableButton.click();
        await page.waitForTimeout(400);
        const table = page.locator("table:not(.sr-only)").first();
        await table.waitFor({ timeout: 10_000 });
        const padding = await table
          .locator("td")
          .first()
          .evaluate((el) => getComputedStyle(el).paddingLeft);
        log.push(`${tag}: padding da célula ${padding}`);
        await table.screenshot({ path: `${OUT}/tabela-${tag}.png` });
        await page.screenshot({
          path: `${OUT}/galeria-${tag}.png`,
          fullPage: true,
        });
        await ctx.close();
      }
    }
  } finally {
    log.push(
      `erros de página: ${errors.length} ${errors.slice(0, 2).join(" // ")}`,
    );
    writeFileSync(`${OUT}/log.txt`, log.join("\n"));
    await browser.close();
  }
  expect(errors).toHaveLength(0);
}, 400_000);
