import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { acceptInvite, createInvite, signIn } from "../support/auth";

/**
 * The three acceptance checks from the Connect brief (86b35d40).
 *
 * The screen is the Connections catalogue and the app page, never the admin URL the first version
 * of these tests expected. An administrator (or the one person in Solo) gets "Configurar" and the
 * existing OAuth-client or token dialog; a member gets "Pedir ao administrador" and no English
 * sentence from the server.
 *
 * These are the acceptance criteria, not a regression suite: each test names the screen the brief
 * fixed, so a failure is a defect against the agreed behaviour rather than a test to rewrite.
 */
const personal = e2eConfig.edition === "personal";
const personalTest = personal ? test : test.skip;
const teamTest = personal ? test.skip : test;
const BASE = e2eConfig.baseURL;
const RUN = Date.now().toString(36);
const MEMBER_EMAIL = `accept.${RUN}@turno.local`;
const MEMBER_NAME = "Acceptance Member";

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let memberState: Awaited<ReturnType<BrowserContext["storageState"]>>;

async function newContext(
  state?: BrowserContext["storageState"],
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    colorScheme: "light",
    ...(state ? { storageState: state } : {}),
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  return context;
}

async function newPage(
  state?: BrowserContext["storageState"],
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await newContext(state);
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.setDefaultNavigationTimeout(120_000);
  return { context, page };
}

async function addServer(context: BrowserContext, key: string) {
  const response = await context.request.post(`${BASE}/api/plugins/servers`, {
    data: { key },
  });
  // 409 is the app already being there; both are a usable row for these checks.
  expect([200, 400, 409]).toContain(response.status());
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  if (personal) return;

  const admin = await newContext();
  const adminPage = await admin.newPage();
  adminPage.setDefaultTimeout(90_000);
  adminPage.setDefaultNavigationTimeout(120_000);
  await signIn(adminPage, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await addServer(admin, "google-sheets");

  const invite = await createInvite(adminPage, MEMBER_EMAIL);
  const member = await newContext();
  const memberPage = await member.newPage();
  memberPage.setDefaultTimeout(90_000);
  memberPage.setDefaultNavigationTimeout(120_000);
  await acceptInvite(
    memberPage,
    invite,
    MEMBER_NAME,
    e2eConfig.inviteePassword,
  );
  await signIn(memberPage, MEMBER_EMAIL, e2eConfig.inviteePassword);
  await member.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  memberState = await member.storageState();
  await member.close();

  adminState = await admin.storageState();
  await admin.close();
}, 180_000);

afterAll(async () => {
  await browser?.close();
});

teamTest(
  "aceite: admin vê Configurar e o diálogo do Cliente OAuth em Connections",
  async () => {
    const { context, page } = await newPage(adminState);
    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    const row = page.getByTestId("plugin-gmail-mcp");
    await row.waitFor({ timeout: 60_000 });
    await expect(row.innerText()).resolves.toContain("Configurar");
    await row.getByRole("button", { name: "Configurar", exact: true }).click();
    await page.waitForURL(/\/connections\/gmail-mcp$/, {
      timeout: 60_000,
    });
    await page
      .getByText("O cliente OAuth está faltando.", { exact: false })
      .first()
      .waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500);
    await page
      .getByRole("button", { name: "Configurar", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 30_000 });
    await expect(dialog.getByText("ID do cliente").count()).resolves.toBe(1);
    await expect(dialog.getByText("Segredo do cliente").count()).resolves.toBe(
      1,
    );
    await expect(dialog.getByText("Configurar Gmail").count()).resolves.toBe(1);
    await context.close();
  },
  300_000,
);

personalTest(
  "aceite: Solo vê o passo do Cliente OAuth e o diálogo na página do app",
  async () => {
    const { context, page } = await newPage();
    await context.request.post(`${BASE}/api/me/onboarding`, {
      data: { completed: true },
    });
    await addServer(context, "google-sheets");
    await page.goto(`${BASE}/connections/google-sheets`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText("Cliente OAuth", { exact: true })
      .first()
      .waitFor({ timeout: 60_000 });
    await page.getByText("Não registrado", { exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 30_000 });
    await expect(dialog.getByText("ID do cliente").count()).resolves.toBe(1);
    await expect(dialog.getByText("Segredo do cliente").count()).resolves.toBe(
      1,
    );
    await context.close();
  },
  300_000,
);

teamTest(
  "aceite: admin vê o campo do token do app de chave e o diálogo",
  async () => {
    const { context, page } = await newPage(adminState);
    await addServer(context, "exa-authenticated");
    await page.goto(`${BASE}/admin/plugins/exa-authenticated`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByText("Token de acesso").first().waitFor({
      timeout: 60_000,
    });
    await expect(page.getByText("Não definido").count()).resolves.toBe(1);
    await page.getByText("Não definido", { exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 30_000 });
    await expect(
      dialog.getByText("Token de acesso", { exact: true }).count(),
    ).resolves.toBe(1);
    await context.close();
  },
  300_000,
);

personalTest(
  "aceite: Solo vê o campo do token do app de chave e o diálogo",
  async () => {
    const { context, page } = await newPage();
    await context.request.post(`${BASE}/api/me/onboarding`, {
      data: { completed: true },
    });
    await addServer(context, "exa-authenticated");
    await page.goto(`${BASE}/connections/exa-authenticated`, {
      waitUntil: "domcontentloaded",
    });
    const connect = page.getByRole("button", { name: /^Conectar/ }).first();
    if (await connect.count()) await connect.click();
    await page.getByText("Token de acesso").first().waitFor({
      timeout: 60_000,
    });
    await expect(page.getByText("Não definido").count()).resolves.toBe(1);
    await page.getByText("Não definido", { exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 30_000 });
    await expect(
      dialog.getByText("Token de acesso", { exact: true }).count(),
    ).resolves.toBe(1);
    await context.close();
  },
  300_000,
);

teamTest(
  "aceite: membro vê Pedir ao administrador e nenhum Ask an admin",
  async () => {
    const { context, page } = await newPage(memberState);
    await page.goto(`${BASE}/connections/google-sheets`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByRole("button", { name: "Pedir ao administrador", exact: true })
      .waitFor({ timeout: 60_000 });
    await expect(page.getByText("Ask an admin").count()).resolves.toBe(0);
    await expect(page.getByText("isn't set up yet").count()).resolves.toBe(0);
    await expect(
      page.getByText("Só um administrador pode configurá-lo.").count(),
    ).resolves.toBeGreaterThan(0);
    await context.close();
  },
  300_000,
);
