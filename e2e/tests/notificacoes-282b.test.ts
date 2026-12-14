import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #282b — the web-push switch in a production build, across a reload.
 *
 * The build is served by `vite preview` (`E2E_PREVIEW=1`), so `import.meta.env.PROD` is true and
 * the boot registers `/sw.js`, exactly as the deployed app does. The profile is persistent because
 * Chrome refuses the Push API in an incognito context; it is the shape a person's browser has.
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

let context: BrowserContext;
let profile = "";

beforeAll(async () => {
  profile = mkdtempSync(join(tmpdir(), "turno-push-282b-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: e2eConfig.desktop,
    permissions: ["notifications"],
  });
  await context.grantPermissions(["notifications"], { origin: BASE });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.close();
}, 300_000);

afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

function browserSwitch(page: Page) {
  return page.getByRole("switch", {
    name: /Avisos neste aparelho|Alerts on this device/,
  });
}

async function waitChecked(page: Page, value: "true" | "false") {
  await page.waitForFunction(
    (wanted) => {
      const labels = ["Avisos neste aparelho", "Alerts on this device"];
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

async function open(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  locale: "pt-BR" | "en",
): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ({ theme, locale }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot-theme", theme);
    },
    { theme, locale },
  );
  return page;
}

for (const [width, height, size] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const mode = `${size}-${theme === "light" ? "claro" : "escuro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      test(`#282b ${mode}`, async () => {
        const page = await open(theme, { width, height }, locale);
        try {
          await page.goto(`${BASE}/settings/notifications`, {
            waitUntil: "domcontentloaded",
          });
          const toggle = browserSwitch(page);
          await toggle.waitFor({ timeout: 60_000 });
          // The subscription belongs to the profile, not to the page: every scenario starts off.
          if ((await toggle.getAttribute("aria-checked")) === "true") {
            await toggle.click();
            await waitChecked(page, "false");
          }

          if (width < 600)
            await toggle.evaluate((element) =>
              element.scrollIntoView({ block: "center" }),
            );
          await page.screenshot({
            path: join(SHOTS, `desligado-${mode}.png`),
          });

          await toggle.click();
          await waitChecked(page, "true");
          await page.waitForTimeout(350);
          await page.screenshot({ path: join(SHOTS, `ligado-${mode}.png`) });

          await page.reload({ waitUntil: "domcontentloaded" });
          await browserSwitch(page).waitFor({ timeout: 60_000 });
          await waitChecked(page, "true");

          await browserSwitch(page).click();
          await waitChecked(page, "false");
          await page.waitForTimeout(350);
          await page.screenshot({
            path: join(SHOTS, `desligado-depois-${mode}.png`),
          });

          await page.reload({ waitUntil: "domcontentloaded" });
          await browserSwitch(page).waitFor({ timeout: 60_000 });
          await waitChecked(page, "false");
        } finally {
          await page.close();
        }
      }, 300_000);
    }
  }
}
