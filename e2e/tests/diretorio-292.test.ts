/**
 * #292 — Browse apps in Portuguese, and the count in the singular and the plural.
 *
 * The app is the mounted one: real shell, auth, theme and CSS. Only the directory's two reads are
 * served by the test, with the shapes the server answers, so the same page can show one app and
 * then two without a vendor account.
 */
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

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-18/292-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

const gmail = {
  slug: "gmail",
  name: "Gmail",
  description: "Read and send email from Gmail.",
  logo: null,
  categories: [],
  actionCount: 12,
  classifiedCount: null,
  permissionCount: null,
  scopedActionCount: null,
  connection: { kind: "consent" },
  enabled: true,
};
const calendar = {
  slug: "googlecalendar",
  name: "Google Calendar",
  description: "Read and create events.",
  logo: null,
  categories: [],
  actionCount: 8,
  classifiedCount: null,
  permissionCount: null,
  scopedActionCount: null,
  connection: { kind: "consent" },
  enabled: true,
};

const pluginPage = {
  catalogue: [
    {
      key: "gmail-mcp",
      title: "Gmail",
      summary: "Read your email.",
      docsUrl: "",
      auth: "user-oauth",
      perInstance: false,
    },
    {
      key: "google-calendar",
      title: "Google Calendar",
      summary: "Read your calendar.",
      docsUrl: "",
      auth: "user-oauth",
      perInstance: false,
    },
  ],
  servers: [
    {
      id: "composio-gmail",
      title: "Gmail",
      vendor: "composio",
      url: "composio://gmail",
      summary: "Read your email.",
      docsUrl: "",
      provenance: "composio",
      hasCredential: true,
      toolsRefreshedAt: null,
      lastError: null,
      addedBy: "me",
      dynamicClient: false,
      authScheme: "OAUTH2",
      tools: [],
      withdrawn: [],
      accountMode: "personal",
      ownerGrants: "any",
      ownerGrantsChosen: null,
    },
    {
      id: "composio-googlecalendar",
      title: "Google Calendar",
      vendor: "composio",
      url: "composio://googlecalendar",
      summary: "Read your calendar.",
      docsUrl: "",
      provenance: "composio",
      hasCredential: true,
      toolsRefreshedAt: null,
      lastError: null,
      addedBy: "me",
      dynamicClient: false,
      authScheme: "OAUTH2",
      tools: [],
      withdrawn: [],
      accountMode: "personal",
      ownerGrants: "any",
      ownerGrantsChosen: null,
    },
  ],
  skills: [],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: true,
  provider: "composio",
};

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let apps = [gmail];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: e2eConfig.desktop });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminState = await context.storageState();
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

async function open(
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  locale: "pt-BR" | "en",
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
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
  await context.route("**/api/plugins", (route) =>
    route.fulfill({ json: pluginPage }),
  );
  await context.route("**/api/plugins/composio/apps*", (route) =>
    route.fulfill({ json: { apps } }),
  );
  await context.route("**/api/plugins/connections", (route) =>
    route.fulfill({ json: { connections: [], redirectUri: null } }),
  );
  await context.route("**/api/plugins/giveable", (route) =>
    route.fulfill({ json: { apps: [] } }),
  );
  await context.route("**/api/plugins/for/*", (route) =>
    route.fulfill({ json: { tools: [], skills: [] } }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  return { context, page };
}

for (const [width, height, size] of [
  [1440, 1000, "1440"],
  [390, 900, "390"],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const mode = `${size}-${theme === "light" ? "claro" : "escuro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      test(`#292 directory ${mode}`, async () => {
        apps = [gmail];
        const { context, page } = await open(theme, { width, height }, locale);
        try {
          await page.goto(`${BASE}/admin/plugins/composio`, {
            waitUntil: "domcontentloaded",
          });
          await page
            .getByTestId("directory-gmail")
            .waitFor({ timeout: 60_000 });
          await page.screenshot({
            path: join(SHOTS, `diretorio-1-${mode}.png`),
          });

          apps = [gmail, calendar];
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.getByTestId("directory-googlecalendar").waitFor({
            timeout: 60_000,
          });
          await page.screenshot({
            path: join(SHOTS, `diretorio-2-${mode}.png`),
          });
        } finally {
          await context.close();
        }
      }, 300_000);
    }
  }
}
