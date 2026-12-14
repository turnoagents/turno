import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { type BrowserContext, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.A3_OUT ?? "/tmp";
const BASE = e2eConfig.baseURL;

test("A3c: o escudo abre as opções de aprovação da conversa", async () => {
  const browser = await chromium.launch();
  const log: string[] = [];
  const errors: string[] = [];
  let state: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;
  try {
    for (const scheme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        colorScheme: scheme,
        storageState: state,
      });
      await ctx.addInitScript(
        (value) => window.localStorage.setItem("openbot-theme", value),
        scheme,
      );
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(String(e)));
      if (!state) {
        await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
        state = await ctx.storageState();
      }
      for (const screen of ["home", "new", "existing"] as const) {
        await page.setViewportSize({ width: 1440, height: 900 });
        if (screen === "home") {
          await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
        } else if (screen === "new") {
          await page.goto(`${BASE}/channel/new`, {
            waitUntil: "domcontentloaded",
          });
          // Select an available Bot; the conversation does not exist yet.
          const response = await page.request.get(`${BASE}/api/agents`);
          const data = await response.json();
          const agents = Array.isArray(data) ? data : (data.agents ?? []);
          expect(agents.length).toBeGreaterThan(0);
          await page.goto(
            `${BASE}/channel/new?agent=${encodeURIComponent(agents[0].id)}`,
            { waitUntil: "domcontentloaded" },
          );
        } else {
          const ed = page
            .locator('[data-slot="composer-input"] [contenteditable]')
            .first();
          await ed.click();
          await ed.pressSequentially("Oi, só um teste");
          await page.keyboard.press("Enter");
          await page.waitForURL(/\/channel\/channel_[^/]+$/, {
            timeout: 60_000,
          });
          // The new conversation hands over to the channel view after the send: the composer is
          // remounted then, and an open popover goes with it. Wait for that handover to settle.
          await page
            .getByText("Oi, só um teste")
            .first()
            .waitFor({ timeout: 30_000 });
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(1500);
        }
        await page
          .locator('[data-slot="composer-permissions"]')
          .first()
          .waitFor({ timeout: 30_000 });
        for (const [w, h] of [
          [1440, 900],
          [390, 844],
        ] as const) {
          await page.setViewportSize({ width: w, height: h });
          if (w === 390)
            await page.locator('[data-slot="composer-more"]').click();
          const url0 = page.url();
          await page
            .locator('[data-slot="composer-permissions"]:visible')
            .first()
            .click();
          const panel = page.locator(
            '[data-slot="conversation-approvals"]:visible',
          );
          // Wait for the popover to open: isVisible() does not wait, and the animation under load
          // outlasts it.
          await panel.first().waitFor({ state: "visible", timeout: 15_000 });
          expect(page.url()).toBe(url0);
          if (screen === "home")
            await panel
              .getByText("Revisão automática", { exact: true })
              .waitFor();
          const expectedSection =
            screen === "home"
              ? "Regras para todos os agentes"
              : "Regras para este agente";
          await panel
            .getByText(expectedSection, { exact: true })
            .first()
            .waitFor({ state: "visible", timeout: 15_000 })
            .catch(async (error: unknown) => {
              // Diagnostic for a failure: what the page shows instead of the expected section.
              await page.screenshot({
                path: `${OUT}/diag-${screen}-${w}-${scheme}.png`,
              });
              const texts = await page
                .locator('[data-slot="conversation-approvals"]')
                .allInnerTexts();
              log.push(
                `diag ${screen} ${w} ${scheme} url=${page.url()} panels=${JSON.stringify(texts).slice(0, 1200)}`,
              );
              throw error;
            });
          // The footer link to Settings is in the panel, below the fold of the "+" menu at 390.
          expect(
            await panel
              .getByRole("link", { name: "Ver todas as regras" })
              .count(),
          ).toBe(1);
          // The panel must stay open through the capture, not only at the first look.
          await page.waitForTimeout(1000);
          expect(
            await page
              .locator('[data-slot="conversation-approvals"]:visible')
              .count(),
          ).toBe(1);
          // Let the popover finish its opening animation before the capture.
          await page.waitForTimeout(400);
          await page.screenshot({
            path: `${OUT}/escudo-${screen}-${w}-${scheme}.png`,
          });
          await page.keyboard.press("Escape");
          if (w === 390) await page.keyboard.press("Escape");
        }
      }
      await ctx.close();
    }
  } finally {
    log.push(
      `erros de página: ${errors.length} ${errors.slice(0, 2).join(" // ")}`,
    );
    writeFileSync(`${OUT}/a3c-log.txt`, log.join("\n"));
    await browser.close();
  }
  expect(errors).toHaveLength(0);
}, 300_000);
