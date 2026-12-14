// Captura do fluxo "conectar um servidor externo" (não commitar).
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const OUT = process.env.CAPTURES_DIR ?? "/tmp/servidor-shots";
mkdirSync(OUT, { recursive: true });
const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log("NOTA:", s);
};

async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

test("servidor externo", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width: 1440, height: 900 },
    locale: "pt-BR",
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: BASE,
  });
  const page = await context.newPage();
  try {
    await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
    await page.goto("/");
    await page.waitForLoadState("networkidle").catch(() => {});
    await page
      .getByRole("button", { name: /^(Servers|Servidores)$/ })
      .first()
      .click();
    await shot(page, "1-menu-servidores");
    await page
      .getByText(/^(Add server|Adicionar servidor)$/)
      .first()
      .click();
    await page.waitForURL(/\/servers/);
    await shot(page, "2-pagina-servidores");
    await page
      .getByRole("button", { name: /Other options|Outras opções/ })
      .first()
      .click();
    await shot(page, "3-outras-opcoes");
    await page
      .getByText(
        /New server on another computer|Novo servidor em outro computador/,
      )
      .first()
      .click();
    await shot(page, "4-dialogo");
    await page
      .getByRole("button", { name: /Create command|Criar comando/ })
      .click();
    await page.waitForTimeout(1500);
    await shot(page, "5-comando");
    const body = await page.locator('[role="dialog"]').innerText();
    const command =
      body.match(/\{ echo TURNO_CLAIM=\S+; curl[^}]+\}[^\n]*/)?.[0] ?? "";
    note(`comando: ${command}`);
    const claim = command.match(/TURNO_CLAIM=(\S+?);/)?.[1];
    if (!claim) throw new Error("sem claim");
    // O que o install-server.sh faz no fim: registra na conta com o claim.
    const reg = await fetch(`${BASE}/api/servers/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        claim,
        address: "https://vps-teste.example.com",
        name: "VPS de teste",
        version: "beta",
        kind: "vps",
      }),
    });
    note(`registro: ${reg.status}`);
    await page.waitForTimeout(4500);
    await shot(page, "6-conectado");
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: /^(Servers|Servidores)$/ })
      .first()
      .click();
    await shot(page, "7-menu-depois");
    note(
      `menu: ${(
        await page
          .locator('[role="menu"]')
          .innerText()
          .catch(() => "?")
      ).replace(/\n/g, " | ")}`,
    );
  } catch (error) {
    await page.screenshot({ path: join(OUT, "ERR.png") }).catch(() => {});
    note(`ERRO: ${String(error).slice(0, 300)}`);
  } finally {
    await browser.close();
  }
}, 180_000);
