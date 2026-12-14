import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #282b — the ask-first switch in the conversation's shield, in the mounted app.
 *
 * The preference is written through the API before each scenario, so the panel is opened over a
 * known server state; then it is switched off in the UI and read again after a reload.
 */
const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-17/282b-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let channelId = "";
let agentId = "";

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminState = await context.storageState();

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "QA-282b-aprovacoes",
      title: "Aprovações",
      roleDescription: "Agente de teste das aprovações.",
      visibility: "private",
    },
  });
  if (!created.ok()) throw new Error(await created.text());
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (!channel.ok()) throw new Error(await channel.text());
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

function shield(page: Page) {
  // The composer's own shield, not the second one the "+" menu repeats.
  return page
    .locator('[data-slot="composer-permissions"][aria-haspopup="dialog"]')
    .first();
}

function askFirst(page: Page) {
  return page.getByRole("switch", {
    name: /Sempre pedir aprovação antes de fazer alterações|Always ask before making changes/,
  });
}

async function waitChecked(page: Page, value: "true" | "false") {
  await page.waitForFunction(
    (wanted) => {
      const labels = [
        "Sempre pedir aprovação antes de fazer alterações",
        "Always ask before making changes",
      ];
      const toggle = [
        ...document.querySelectorAll<HTMLElement>('[role="switch"]'),
      ].find((element) =>
        labels.includes(element.getAttribute("aria-label") ?? ""),
      );
      return (
        toggle?.getAttribute("aria-checked") === wanted &&
        !toggle.hasAttribute("data-disabled")
      );
    },
    value,
    { timeout: 20_000 },
  );
}

async function openPanel(page: Page) {
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  const direct = shield(page);
  await direct.waitFor({ state: "attached", timeout: 60_000 });
  if (await direct.isVisible()) {
    await direct.scrollIntoViewIfNeeded();
    await direct.click();
  } else {
    // On the phone the composer keeps the shield in the "+" menu, drawn in place when pressed.
    await page
      .getByRole("button", {
        name: /More message options|Mais opções d[ae] mensagem/,
      })
      .click();
    await page
      .locator('[data-slot="composer-permissions"]:visible')
      .first()
      .click();
  }
  await askFirst(page).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(250);
}

for (const [width, height, size] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const mode = `${size}-${theme === "light" ? "claro" : "escuro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      test(`#282b approvals ${mode}`, async () => {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: theme,
          storageState: adminState,
        });
        await context.addInitScript(
          ({ theme, locale }) => {
            localStorage.setItem("openbot.locale", locale);
            localStorage.setItem("openbot-theme", theme);
          },
          { theme, locale },
        );
        const page = await context.newPage();
        page.setDefaultTimeout(120_000);
        try {
          const on = await page.request.patch(
            `${BASE}/api/approvals/preferences`,
            { data: { enabled: true } },
          );
          if (!on.ok()) throw new Error(await on.text());

          await openPanel(page);
          await waitChecked(page, "true");
          await page.screenshot({
            path: join(SHOTS, `aprovacoes-ligado-${mode}.png`),
          });

          await askFirst(page).click();
          await waitChecked(page, "false");
          await page.screenshot({
            path: join(SHOTS, `aprovacoes-desligado-${mode}.png`),
          });

          const inbox = (await (
            await page.request.get(`${BASE}/api/approvals`)
          ).json()) as { enabled?: boolean };
          if (inbox.enabled !== false)
            throw new Error(`server still says enabled=${inbox.enabled}`);

          await openPanel(page);
          await waitChecked(page, "false");
        } finally {
          await context.close();
        }
      }, 300_000);
    }
  }
}
