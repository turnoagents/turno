import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.A3_OUT ?? "/tmp";
const BASE = e2eConfig.baseURL;

test("A3: barra de mensagem no app logado", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const log: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
    await page.goto(`${BASE}/channel/new`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    const bar = page.locator('[data-slot="composer"]').first();
    await bar.waitFor({ timeout: 30_000 });
    await page.screenshot({ path: `${OUT}/app-novo-1440.png` });
    const slots = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '[data-slot^="composer"], [data-slot="conversation-model"]',
        ),
      ].map((e) => e.getAttribute("data-slot")),
    );
    log.push(`slots: ${[...new Set(slots)].join(", ")}`);
    log.push(
      `placeholder: ${await page.locator('[data-slot="composer-input"]').innerText()}`,
    );

    // anexo
    const file = `${OUT}/a3-anexo.txt`;
    writeFileSync(file, "teste de anexo A3");
    const chooser = page
      .waitForEvent("filechooser", { timeout: 5000 })
      .catch(() => null);
    await page.locator('[data-slot="composer-attach"]').first().click();
    const fc = await chooser;
    log.push(`anexo: file chooser ${fc ? "abriu" : "NÃO abriu"}`);
    if (fc) {
      await fc.setFiles(file);
      await page.waitForTimeout(1500);
      log.push(
        `anexo: chip na faixa ${(await page.getByText("a3-anexo.txt").count()) > 0}`,
      );
    }
    await page.screenshot({ path: `${OUT}/app-anexo-1440.png` });

    // objetivo
    await page.locator('[data-slot="composer-goal"]').first().click();
    await page.keyboard.type("Fechar o relatório");
    await page.keyboard.press("Enter");
    log.push(
      `objetivo: ${await page.locator('[data-slot="composer-goal"]').first().innerText()}`,
    );

    // modelo
    const model = page
      .locator('[data-slot="composer-model"], [data-slot="conversation-model"]')
      .first();
    log.push(
      `modelo: seletor ${(await model.count()) > 0 ? "presente" : "ausente (um só modelo ou sem catálogo)"}`,
    );
    const modelOff = await model.isDisabled();
    log.push(
      `modelo: ${modelOff ? "desativado (harness sem conta de IA: catálogo não escolhível)" : "ativo"}; rótulo "${await model.innerText()}"`,
    );
    if ((await model.count()) && !modelOff) {
      await model.click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}/app-modelo-1440.png` });
      const opts = await page.locator('[role="option"]').allInnerTexts();
      log.push(
        `modelo: opções ${opts.length}: ${opts.slice(0, 4).join(" | ")}`,
      );
      await page.keyboard.press("Escape");
    }
    // ditado / voz
    log.push(
      `ditado: ${(await page.locator('[data-slot="composer-dictate"]').count()) > 0 ? "visível" : "oculto"}`,
    );
    log.push(
      `voz: ${(await page.getByRole("button", { name: "Start voice call" }).count()) > 0 ? "visível" : "oculto"}`,
    );
    // permissões
    await page.locator('[data-slot="composer-permissions"]').first().click();
    await page.waitForTimeout(1500);
    log.push(`permissões → ${new URL(page.url()).pathname}`);

    // 390
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/channel/new`, { waitUntil: "domcontentloaded" });
    await page
      .locator('[data-slot="composer"]')
      .first()
      .waitFor({ timeout: 30_000 });
    await page.screenshot({ path: `${OUT}/app-novo-390.png` });
    await page.locator('[data-slot="composer-more"]').click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/app-mais-390.png` });
    log.push(
      `390 "+": ${(await page.locator('[data-slot="popover-content"]').innerText()).replace(/\n/g, " | ")}`,
    );
  } finally {
    log.push(
      `erros de página: ${errors.length} ${errors.slice(0, 2).join(" // ")}`,
    );
    writeFileSync(`${OUT}/a3-app-log.txt`, log.join("\n"));
    await browser.close();
  }
  expect(errors).toHaveLength(0);
}, 180_000);
