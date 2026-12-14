import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL, spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #504: the celebration opens once when the first-run card is finished, and the seven-stop tour
 * walks the Home. The captures cover the pop-up and every stop at 1440/390, light/dark, pt/en.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURES_504 ?? join(tmpdir(), "e2e-504");
mkdirSync(SHOTS, { recursive: true });
const sql = new SQL(process.env.DATABASE_URL ?? "");

let browser: Browser;
let admin: BrowserContext;
let userId = "";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

const SHAPES = [
  { size: [1440, 900], theme: "light", label: "1440-claro" },
  { size: [1440, 900], theme: "dark", label: "1440-escuro" },
  { size: [390, 844], theme: "light", label: "390-claro" },
  { size: [390, 844], theme: "dark", label: "390-escuro" },
] as const;
const LOCALES = ["pt-BR", "en"] as const;

function seedFakePlan(): string {
  const homeRoot = process.env.HERMES_MODEL_ACCOUNTS_HOME;
  const source = process.env.HERMES_MODEL_ACCOUNTS_SOURCE;
  const python = process.env.HERMES_MODEL_ACCOUNTS_PYTHON;
  if (!homeRoot || !source || !python)
    throw new Error("the Hermes model-account runtime is not configured");
  const home = join(
    homeRoot,
    createHash("sha256").update(`person:${userId}`).digest("hex"),
  );
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, "config.yaml"),
    "auth:\n  adopt_external_logins: false\n",
    { mode: 0o600 },
  );
  const script = join(
    import.meta.dir,
    "../../server/scripts/hermes-model-accounts.py",
  );
  const payload = JSON.stringify({ apiKey: "fake-plan-key", label: "Conta 1" });
  const add = spawnSync({
    cmd: [
      "sh",
      "-c",
      `printf '%s' '${payload}' | HOME='${home}' HERMES_HOME='${home}' HERMES_DISABLE_LAZY_INSTALLS=1 '${python}' -I '${script}' '${source}' openai-codex add`,
    ],
    stderr: "pipe",
    stdout: "pipe",
  });
  if (add.exitCode !== 0)
    throw new Error(
      `the fake plan was not added: ${add.stderr.toString().slice(0, 400)}`,
    );
  const created = (JSON.parse(add.stdout.toString()) as { createdId?: string })
    .createdId;
  if (!created) throw new Error("the fake plan returned no entry");
  return created;
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  admin = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await admin.newPage();
  page.setDefaultTimeout(60_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  const [user] = await sql`
    select id from users where email = ${e2eConfig.adminEmail} limit 1
  `;
  expect(user?.id).toBeTruthy();
  userId = user.id as string;

  // Agents + AI complete the checklist; the phone is optional since #503, so the Home celebrates
  // the completed first run without drawing the start card.
  const installed = await admin.request.post(
    `${BASE}/api/agents/templates/qa/install`,
    { data: {} },
  );
  expect(installed.ok()).toBe(true);
  const poolEntryId = seedFakePlan();
  await sql`
    insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, account_identifier, priority, status)
    values ('person', ${userId}, 'openai-codex', 'Conta 1', 'subscription', ${poolEntryId}, null, 0, 'ok')
  `;

  /*
   * Warm the Home route before the first test. The dev server compiles it on first visit, and
   * when this file runs first (its own account, #543) that cost landed inside the pop-up's 90 s
   * wait. The celebration the warm-up opens is cleared again; every test resets it anyway.
   */
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page
    .getByTestId("onboarding-celebration")
    .waitFor({ timeout: 240_000 });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const [row] = await sql`
      select onboarding_celebrated_at from users where id = ${userId}
    `;
    if (row?.onboarding_celebrated_at) break;
    await Bun.sleep(100);
  }
  await resetCelebration();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

async function resetCelebration() {
  await sql`update users set onboarding_celebrated_at = null where id = ${userId}`;
}

async function open(
  size: readonly [number, number],
  theme: "light" | "dark",
  locale: "pt-BR" | "en",
): Promise<{ context: BrowserContext; page: Page }> {
  /*
   * THE PHONE IS THE INSTALLED APP, not a narrow browser window: the bottom tabs only exist there
   * (`PhoneTabBar` asks the device), and the design's 390 is that app. The desktop stays desktop.
   */
  const phone = size[0] === 390;
  const context = await browser.newContext({
    colorScheme: theme,
    ...(phone ? { hasTouch: true, isMobile: true, userAgent: IPHONE } : {}),
    locale,
    viewport: { height: size[1], width: size[0] },
  });
  await context.addCookies(await admin.cookies());
  await context.addInitScript(
    (settings: { locale: string; phone: boolean; theme: string }) => {
      if (settings.phone) {
        Object.defineProperty(navigator, "standalone", {
          configurable: true,
          get: () => true,
        });
        Object.defineProperty(navigator, "userAgentData", {
          configurable: true,
          get: () => undefined,
        });
      }
      localStorage.setItem("openbot.locale", settings.locale);
      localStorage.setItem("openbot.theme", settings.theme);
    },
    { locale, phone, theme },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  return { context, page };
}

const showTour = (locale: string) =>
  locale === "pt-BR" ? "Mostrar como funciona" : "Show me how it works";
const finish = (locale: string) =>
  locale === "pt-BR" ? "Começar a usar" : "Start using it";
const skip = (locale: string) =>
  locale === "pt-BR" ? "Pular tour" : "Skip tour";
const stepLabel = (locale: string, n: number) =>
  new RegExp(
    locale === "pt-BR" ? `^Passo ${n} de \\d+$` : `^Step ${n} of \\d+$`,
  );

/**
 * The card is optional since #503: agents + AI close it, so the seeded session no longer draws a
 * start card. The celebration follows the completed checklist and opens on the Home by itself.
 */
async function celebrate(page: Page) {
  const popup = page.getByTestId("onboarding-celebration");
  await popup.waitFor();
  await page.waitForTimeout(350);
  return popup;
}

test("the pop-up opens, saves the celebration, and never repeats after a reload", async () => {
  await resetCelebration();
  const { context, page } = await open([1440, 900], "light", "pt-BR");
  try {
    const popup = await celebrate(page);
    expect(await popup.textContent()).toContain("Tudo pronto");
    expect(await popup.textContent()).toContain("Depois, em Ajustes");
    const [row] = await sql`
      select onboarding_celebrated_at from users where id = ${userId}
    `;
    expect(row?.onboarding_celebrated_at).not.toBeNull();

    await popup.getByRole("button", { name: "Fechar" }).click();
    // The dialog closes with an animation; count it only after it left the DOM.
    await page
      .getByTestId("onboarding-celebration")
      .waitFor({ state: "detached", timeout: 10_000 });
    expect(await page.getByTestId("onboarding-celebration").count()).toBe(0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(500);
    expect(await page.getByTestId("onboarding-celebration").count()).toBe(0);
    expect(await page.getByTestId("start-card").count()).toBe(0);
  } finally {
    await context.close();
  }
}, 120_000);

test("the tour can be skipped on the first stop", async () => {
  await resetCelebration();
  const { context, page } = await open([1440, 900], "light", "pt-BR");
  try {
    const popup = await celebrate(page);
    await popup.getByRole("button", { name: showTour("pt-BR") }).click();
    await page.getByTestId("home-tour").waitFor();
    await page.getByText(stepLabel("pt-BR", 1)).waitFor();
    await page
      .locator('[data-testid="home-tour"] [data-visible="yes"]')
      .waitFor();
    await page.getByRole("button", { name: skip("pt-BR") }).click();
    await page.waitForTimeout(300);
    expect(await page.getByTestId("home-tour").count()).toBe(0);
  } finally {
    await context.close();
  }
}, 120_000);

test("pop-up and the seven stops at 1440/390, light/dark, pt/en", async () => {
  for (const locale of LOCALES) {
    for (const shape of SHAPES) {
      await resetCelebration();
      const { context, page } = await open(shape.size, shape.theme, locale);
      const lang = locale === "en" ? "en" : "pt";
      try {
        const popup = await celebrate(page);
        await page.screenshot({
          path: join(SHOTS, `504-parabens-${shape.label}-${lang}.png`),
        });

        await popup.getByRole("button", { name: showTour(locale) }).click();
        await page.getByTestId("home-tour").waitFor();
        let stops = 0;
        for (let n = 1; n <= 7; n += 1) {
          stops = n;
          await page.getByText(stepLabel(locale, n)).waitFor();
          // The cursor walk and the balloon's fade are part of the design: wait for the fade.
          await page
            .locator('[data-testid="home-tour"] [data-visible="yes"]')
            .waitFor();
          await page.waitForTimeout(250);
          await page.screenshot({
            path: join(SHOTS, `504-tour-${n}-${shape.label}-${lang}.png`),
          });
          /*
           * THE LAST BUTTON IS THE PRIMARY. The footer is dots, Back (when it exists) and the
           * primary; reading it by role or text proved brittle across Playwright's accessible-name
           * matching, while the structural last button is exactly what the design draws.
           */
          const primary = page
            .locator('[data-testid="home-tour"] [role="dialog"] button')
            .last();
          const label = (await primary.textContent())?.trim();
          await primary.click();
          if (label === finish(locale)) break;
        }
        // Every stop the design draws has a place in today's Home, on both sizes.
        expect(stops).toBe(7);
        await page.waitForTimeout(300);
        expect(await page.getByTestId("home-tour").count()).toBe(0);
      } finally {
        await context.close();
      }
    }
  }
}, 600_000);
