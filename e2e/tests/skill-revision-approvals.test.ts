import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * SKILL-AUTO, the switch against the real server: Settings › Approvals, on, saved, and back off.
 *
 * The line in the chat is photographed from the real components (`app/tests/skill-revised.test.ts`);
 * this file is the other half, because a switch only means anything when the route that the revision
 * tool reads keeps it.
 */
const BASE = e2eConfig.baseURL;
/*
 * The shared screenshots folder, from the worktree rather than from the repository root: a worktree
 * under `turno/trabalho/` is three levels deeper than one beside the checkout.
 */
const SHOTS = join(
  import.meta.dir,
  "../../../../../plataforma-agentes-screenshots/skill-revised-prisma",
);
mkdirSync(SHOTS, { recursive: true });

const TITLE = "Pedir aprovação antes de um agente revisar uma habilidade";

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();
  // A suite that runs twice must not start from the previous run's answer.
  const off = await context.request.patch(`${BASE}/api/settings/preferences`, {
    data: { skillsReviseRequiresApproval: false },
  });
  expect(off.ok()).toBe(true);
  await context.close();
}, 180000);
afterAll(async () => {
  await browser?.close();
});

async function open(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript((value) => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", value);
  }, theme);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/settings/approvals`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByText(TITLE, { exact: true }).waitFor({
    state: "visible",
    timeout: 60_000,
  });
  await page.waitForTimeout(500);
  return { context, page };
}

/** The row's own switch, found from its title rather than by position on the page. */
function rowSwitch(page: Page) {
  return page
    .getByText(TITLE, { exact: true })
    .locator("xpath=ancestor::*[@data-slot='item'][1]")
    .getByRole("switch");
}

for (const [width, height, name] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`the switch saves through the real route, ${name} ${theme}`, async () => {
      const suffix = `${name}-${theme === "light" ? "claro" : "escuro"}`;
      const { context, page } = await open(theme, { width, height });
      try {
        const toggle = rowSwitch(page);
        expect(await toggle.count()).toBe(1);
        // Off by default.
        expect(await toggle.getAttribute("data-checked")).toBeNull();
        const row = page
          .getByText(TITLE, { exact: true })
          .locator("xpath=ancestor::*[@data-slot='item'][1]");
        await row.screenshot({
          path: join(SHOTS, `aprovacoes-linha-${suffix}.png`),
        });
        await page.screenshot({
          path: join(SHOTS, `aprovacoes-${suffix}.png`),
          fullPage: false,
        });

        // Turning it on writes the person's preference, and the server keeps it.
        await toggle.click();
        await page.waitForTimeout(600);
        const kept = await context.request.get(
          `${BASE}/api/settings/preferences`,
        );
        expect(kept.ok()).toBe(true);
        const body = (await kept.json()) as {
          preferences: { skillsReviseRequiresApproval: boolean };
        };
        expect(body.preferences.skillsReviseRequiresApproval).toBe(true);
        expect(await toggle.getAttribute("data-checked")).not.toBeNull();
      } finally {
        // Left off, so the next run starts from the default the acceptance describes.
        await context.request.patch(`${BASE}/api/settings/preferences`, {
          data: { skillsReviseRequiresApproval: false },
        });
        await context.close();
      }
    }, 180000);
  }
}
