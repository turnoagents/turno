import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.A3_OUT ?? "/tmp";
const BASE = e2eConfig.baseURL;

test("A3b: objetivo na API e composer da página inicial em pílula", async () => {
  const browser = await chromium.launch();
  const log: string[] = [];
  const errors: string[] = [];
  try {
    for (const scheme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        colorScheme: scheme,
      });
      await ctx.addInitScript(
        (value) => window.localStorage.setItem("openbot-theme", value),
        scheme,
      );
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(String(e)));
      await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        // página inicial
        await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
        await page
          .locator('[data-slot="composer"]')
          .first()
          .waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        const home = await page
          .locator('[data-slot="composer"]')
          .first()
          .boundingBox();
        log.push(
          `${scheme} ${w}: home pílula ${Math.round(home?.width ?? 0)}x${Math.round(home?.height ?? 0)}; objetivo na home: ${await page.locator('[data-slot="composer-goal"]').count()}`,
        );
        await page.screenshot({ path: `${OUT}/inicio-${w}-${scheme}.png` });
        // conversa nova + objetivo
        await page.goto(`${BASE}/channel/new`, {
          waitUntil: "domcontentloaded",
        });
        await page
          .locator('[data-slot="composer"]')
          .first()
          .waitFor({ timeout: 30_000 });
        if (w === 1440 && scheme === "light") {
          // enviar cria a conversa; o objetivo só existe com uma conversa
          const ed = page
            .locator('[data-slot="composer-input"] [contenteditable]')
            .first();
          await ed.click();
          await ed.pressSequentially("Oi, só um teste");
          await page.keyboard.press("Enter");
          await page
            .waitForURL(/\/channel\/[^/]+$/, { timeout: 30_000 })
            .catch(() => {});
          await page.waitForTimeout(1500);
          log.push(
            `url após enviar: ${new URL(page.url()).pathname.replace(/[0-9a-f-]{20,}/, ":id")}`,
          );
          const goalChip = page.locator('[data-slot="composer-goal"]').first();
          if (await goalChip.count()) {
            await goalChip.click();
            await page.keyboard.type("Fechar o relatório do mês");
            await page.screenshot({
              path: `${OUT}/objetivo-popover-${w}-${scheme}.png`,
            });
            await page.keyboard.press("Enter");
            await page.waitForTimeout(800);
            log.push(`objetivo: ${await goalChip.innerText()}`);
            await page.reload({ waitUntil: "domcontentloaded" });
            await page
              .locator('[data-slot="composer-goal"]')
              .first()
              .waitFor({ timeout: 30_000 });
            log.push(
              `objetivo após recarregar (vem do servidor): ${await page.locator('[data-slot="composer-goal"]').first().innerText()}`,
            );
            await page.screenshot({
              path: `${OUT}/conversa-objetivo-${w}-${scheme}.png`,
            });
            await page.locator('[data-slot="composer-goal"]').first().click();
            await page.getByRole("button", { name: "Limpar" }).click();
            await page.waitForTimeout(800);
            log.push(
              `após limpar: ${await page.locator('[data-slot="composer-goal"]').first().innerText()}`,
            );
          } else log.push("conversa criada sem chip de objetivo");
        }
      }
      await ctx.close();
    }
  } finally {
    log.push(
      `erros de página: ${errors.length} ${errors.slice(0, 2).join(" // ")}`,
    );
    writeFileSync(`${OUT}/a3b-log.txt`, log.join("\n"));
    await browser.close();
  }
  expect(errors).toHaveLength(0);
}, 300_000);
