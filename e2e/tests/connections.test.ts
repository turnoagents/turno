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
 * The connector map in both editions.
 *
 * A person on their own adds an app and connects it in one press; an organisation has an admin
 * who turns the app on and configures the deployment's half before anybody can connect. The two
 * screens are the same component under different paths, so a press that works in one edition and
 * not the other is exactly the regression this file exists to catch.
 *
 * The OAuth connectors are exercised with a client registered through the real admin API and a
 * fake `client_id`, and the navigation to the vendor is aborted at the browser boundary: the test
 * proves the app minted the vendor's authorization URL, and never shows a consent screen or
 * authorizes anything. Dynamic registration at the vendor is not exercised (no external call).
 */
const personal = e2eConfig.edition === "personal";
const personalTest = personal ? test : test.skip;
const teamTest = personal ? test.skip : test;
const BASE = e2eConfig.baseURL;
const RUN = Date.now().toString(36);
const MEMBER_EMAIL = `sentinel.connect.${RUN}@turno.local`;
const MEMBER_NAME = "Sentinel Conexões";

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let memberState: Awaited<ReturnType<BrowserContext["storageState"]>>;

async function withInit(context: BrowserContext): Promise<BrowserContext> {
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  return context;
}

async function newPage(state?: BrowserContext["storageState"]): Promise<{
  context: BrowserContext;
  page: Page;
}> {
  const context = await withInit(
    await browser.newContext({
      viewport: e2eConfig.desktop,
      colorScheme: "light",
      ...(state ? { storageState: state } : {}),
    }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.setDefaultNavigationTimeout(120_000);
  return { context, page };
}

function abortExternal(context: BrowserContext): string[] {
  const external: string[] = [];
  void context.route("**/*", async (route) => {
    const url = route.request().url();
    if (
      url.startsWith(BASE) ||
      url.startsWith("data:") ||
      url.startsWith("blob:") ||
      url.startsWith("ws:")
    ) {
      await route.continue();
      return;
    }
    external.push(url);
    await route.abort();
  });
  return external;
}

async function addServer(context: BrowserContext, key: string): Promise<void> {
  const response = await context.request.post(`${BASE}/api/plugins/servers`, {
    data: { key },
  });
  expect([200, 409]).toContain(response.status());
}

async function registerClient(
  context: BrowserContext,
  key: string,
): Promise<void> {
  const response = await context.request.post(
    `${BASE}/api/plugins/servers/${key}/oauth-client`,
    { data: { clientId: "e2e-fake-client", clientSecret: "e2e-fake-secret" } },
  );
  expect(response.status()).toBe(200);
}

async function waitForExternal(
  page: Page,
  external: string[],
  matches: (url: string) => boolean,
): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const found = external.find(matches);
    if (found) return found;
    await page.waitForTimeout(250);
  }
  return external.find(matches) ?? "";
}

async function completeOnboarding(context: BrowserContext): Promise<void> {
  await context.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  if (personal) return;

  // One sign-in per role, then each test gets its own context from the state. The team run has
  // to add the apps before the member test: a person only sees what an admin turned on.
  const admin = await withInit(
    await browser.newContext({
      viewport: e2eConfig.desktop,
      colorScheme: "light",
    }),
  );
  const adminPage = await admin.newPage();
  adminPage.setDefaultTimeout(90_000);
  adminPage.setDefaultNavigationTimeout(120_000);
  await signIn(adminPage, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await addServer(admin, "notion");
  await registerClient(admin, "notion");
  await addServer(admin, "google-sheets");

  const invite = await createInvite(adminPage, MEMBER_EMAIL);
  const member = await withInit(
    await browser.newContext({
      viewport: e2eConfig.desktop,
      colorScheme: "light",
    }),
  );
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
  await completeOnboarding(member);
  memberState = await member.storageState();
  await member.close();

  adminState = await admin.storageState();
  await admin.close();
}, 180_000);

afterAll(async () => {
  await browser?.close();
});

personalTest(
  "pessoal: a linha inteira abre a página do app, e o botão Conectar conecta",
  async () => {
    const { context, page } = await newPage();
    await completeOnboarding(context);
    await addServer(context, "notion");
    await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
    const row = page.getByTestId("account-notion");
    const rowLink = row.getByRole("link").first();
    await rowLink.waitFor();
    // Enter on the focused row link opens the app's page, as a press does.
    await rowLink.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/connections\/notion$/, { timeout: 60_000 });
    await page.getByText("Experimente pedir").waitFor();
    await context.close();
  },
  300_000,
);

personalTest(
  "pessoal: OAuth dinâmico leva ao login do fornecedor nos três conectores",
  async () => {
    const { context, page } = await newPage();
    const external = abortExternal(context);
    await completeOnboarding(context);

    for (const [key, host] of [
      ["notion", "mcp.notion.com"],
      ["linear", "mcp.linear.app"],
      ["monday", "auth.monday.com"],
    ] as const) {
      await addServer(context, key);
      await registerClient(context, key);
      external.length = 0;
      await page.goto(`${BASE}/connections`, {
        waitUntil: "domcontentloaded",
      });
      // The row opens the app's page; the button beside it is what connects.
      await page
        .getByTestId(`account-${key}`)
        .getByRole("button", { name: "Conectar", exact: true })
        .click();
      const url = await waitForExternal(page, external, (one) =>
        one.includes(host),
      );
      expect(url).toContain(host);
      expect(url).toContain("client_id=e2e-fake-client");
      await page.waitForTimeout(1200);
    }
    await context.close();
  },
  300_000,
);

personalTest(
  "pessoal: OAuth do admin mostra o cliente OAuth e leva ao Google",
  async () => {
    const { context, page } = await newPage();
    const external = abortExternal(context);
    await completeOnboarding(context);
    await addServer(context, "google-sheets");

    await page.goto(`${BASE}/connections/google-sheets`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("button", { name: /Cliente OAuth/ }).waitFor();
    await expect(page.getByText("Não registrado").count()).resolves.toBe(1);
    await page.getByText("Não registrado", { exact: true }).click();
    await expect(
      page.getByRole("dialog").getByText("ID do cliente").count(),
    ).resolves.toBe(1);
    await expect(
      page.getByRole("dialog").getByText("Segredo do cliente").count(),
    ).resolves.toBe(1);
    await page.keyboard.press("Escape");

    for (const key of ["google-sheets", "gmail-mcp", "google-calendar"]) {
      if (key !== "google-sheets") await addServer(context, key);
      await registerClient(context, key);
      external.length = 0;
      await page.goto(`${BASE}/connections/${key}`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByRole("button", { name: "Conectar", exact: true }).click();
      const url = await waitForExternal(page, external, (one) =>
        one.includes("accounts.google.com"),
      );
      expect(url).toContain("accounts.google.com");
      expect(url).toContain("client_id=e2e-fake-client");
      await page.waitForTimeout(1200);
    }
    await context.close();
  },
  300_000,
);

personalTest(
  "pessoal: Usar chave, no cartão do par, abre o campo do token",
  async () => {
    const { context, page } = await newPage();
    await completeOnboarding(context);
    await addServer(context, "exa-authenticated");
    await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
    await page.getByRole("textbox", { name: "Buscar aplicativos" }).fill("exa");
    /*
     * The two ways into Exa are one card: the free press and "Usar chave". The keyed press is the
     * one the keyed row used to offer, so it still adds the app and opens the token field.
     */
    const row = page.getByTestId("account-exa");
    await expect(row.innerText()).resolves.toContain("Usar chave");
    await row.getByRole("button", { name: "Usar chave", exact: true }).click();
    await page.waitForURL(/\/connections\/exa-authenticated$/, {
      timeout: 60_000,
    });
    await page.getByText("Token de acesso").first().waitFor({
      timeout: 60_000,
    });
    await context.close();
  },
  300_000,
);

personalTest(
  "pessoal: app de chave abre a configuração e pede o token",
  async () => {
    const { context, page } = await newPage();
    await completeOnboarding(context);
    for (const key of [
      "parallel-authenticated",
      "exa-authenticated",
      "firecrawl-authenticated",
    ]) {
      await page.goto(`${BASE}/connections/${key}`, {
        waitUntil: "domcontentloaded",
      });
      // The app's own page, drawn: either the add row (not on yet) or the token row (on).
      await page.getByText("Conexão", { exact: true }).waitFor({
        timeout: 60_000,
      });
      const add = page.getByText(/^Adicionar .*\(API key\)$/);
      if (await add.count()) {
        await page
          .getByRole("button", { name: /^Conectar/ })
          .first()
          .click();
      }
      await page.getByRole("button", { name: /Token de acesso/ }).waitFor();
      await expect(page.getByText("Não definido").count()).resolves.toBe(1);
    }
    await context.close();
  },
  300_000,
);

personalTest(
  "pessoal: app sem login é ativado com um clique",
  async () => {
    const { context, page } = await newPage();
    await completeOnboarding(context);
    await page.goto(`${BASE}/connections`, {
      waitUntil: "domcontentloaded",
    });
    for (const key of ["parallel", "exa", "firecrawl"]) {
      const row = page.getByTestId(`account-${key}`);
      if ((await row.innerText()).includes("Adicionar")) {
        await row
          .getByRole("button", { name: "Adicionar", exact: true })
          .click();
        await page.waitForTimeout(1500);
      }
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    for (const key of ["parallel", "exa", "firecrawl"]) {
      await expect(
        page.getByTestId(`account-${key}`).innerText(),
      ).resolves.toContain("Ativado");
    }
    await context.close();
  },
  300_000,
);

personalTest(
  "pessoal: sem chave do broker, Connections não oferece um diretório vazio",
  async () => {
    const { context, page } = await newPage();
    await completeOnboarding(context);
    await page.goto(`${BASE}/connections`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByText("Explorar aplicativos").count()).resolves.toBe(
      0,
    );
    await page.goto(`${BASE}/settings/setup`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByText("Primeiros passos").first().waitFor();
    await page.getByText("Mais aplicativos").waitFor();
    await expect(
      page
        .getByText(
          "Sem isso, você só pode conectar os aplicativos incluídos em Turno.",
        )
        .count(),
    ).resolves.toBe(1);
    await context.close();
  },
  300_000,
);

teamTest(
  "time: Usar chave na lista de um app de chave leva à página do admin",
  async () => {
    const { context, page } = await newPage(adminState);
    await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
    await page.getByRole("textbox", { name: "Buscar aplicativos" }).fill("exa");
    /*
     * A key app nobody added is the catalogue half of the pair's card: the keyed press adds it and
     * opens the token, exactly as the keyed row's own Configure did.
     */
    const row = page.getByTestId("catalog-exa");
    await expect(row.innerText()).resolves.toContain("Usar chave");
    await row.getByRole("button", { name: "Usar chave", exact: true }).click();
    await page.waitForURL(/\/admin\/plugins\/exa-authenticated$/, {
      timeout: 60_000,
    });
    await page.getByText("Token de acesso").first().waitFor({
      timeout: 60_000,
    });
    await context.close();
  },
  300_000,
);

teamTest(
  "time: as duas metades da lista são a mesma linha, sem cartão e com o mesmo ícone",
  async () => {
    const { context, page } = await newPage(adminState);
    await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
    // An app the person has (or the company added) and a catalogue app nobody added: one shape.
    const added = page.getByTestId("account-notion");
    const catalog = page.getByTestId("catalog-exa");
    await added.waitFor({ timeout: 60_000 });
    await catalog.waitFor({ timeout: 60_000 });
    for (const row of [added, catalog]) {
      const className = (await row.getAttribute("class")) ?? "";
      expect(className).toContain("hover:bg-muted/60");
      expect(className).not.toContain("bg-card");
      // The whole row is the way in, and it is one link with the app's name.
      await expect(row.getByRole("link").count()).resolves.toBe(1);
      await expect(
        row.locator("span.rounded-\\[10px\\]").count(),
      ).resolves.toBe(1);
    }
    await context.close();
  },
  300_000,
);

teamTest(
  "time: a página do app tem o cliente OAuth e o token, e o Connect funciona depois",
  async () => {
    const { context, page } = await newPage(adminState);
    const external = abortExternal(context);
    await page.goto(`${BASE}/admin/plugins/google-sheets`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("button", { name: /Cliente OAuth/ }).waitFor();
    await page.getByText("Não registrado", { exact: true }).click();
    await expect(
      page.getByRole("dialog").getByText("ID do cliente").count(),
    ).resolves.toBe(1);
    await page.keyboard.press("Escape");
    await registerClient(context, "google-sheets");

    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByTestId("plugin-google-sheets")
      .getByRole("button", { name: "Conectar", exact: true })
      .click();
    const url = await waitForExternal(page, external, (one) =>
      one.includes("accounts.google.com"),
    );
    expect(url).toContain("accounts.google.com");
    await context.close();
  },
  300_000,
);

teamTest(
  "time: app de chave tem o campo de token na página do admin",
  async () => {
    const { context, page } = await newPage(adminState);
    await addServer(context, "exa-authenticated");
    await page.goto(`${BASE}/admin/plugins/exa-authenticated`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByRole("button", { name: /Token de acesso/ })
      .waitFor({ timeout: 60_000 });
    await page.getByText("Não definido", { exact: true }).click();
    await expect(
      page
        .getByRole("dialog")
        .getByText("Token de acesso", { exact: true })
        .count(),
    ).resolves.toBe(1);
    await context.close();
  },
  300_000,
);

teamTest(
  "time: OAuth dinâmico leva o admin ao login do fornecedor",
  async () => {
    const { context, page } = await newPage(adminState);
    const external = abortExternal(context);
    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByTestId("plugin-notion")
      .getByRole("button", { name: "Conectar", exact: true })
      .click();
    const url = await waitForExternal(page, external, (one) =>
      one.includes("mcp.notion.com"),
    );
    expect(url).toContain("mcp.notion.com");
    await context.close();
  },
  300_000,
);

teamTest(
  "time: app sem login entra no catálogo com um clique",
  async () => {
    const { context, page } = await newPage(adminState);
    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByTestId("plugin-exa")
      .getByRole("button", { name: "Conectar", exact: true })
      .click();
    await page.getByTestId("plugin-exa").waitFor();
    await expect(page.getByTestId("plugin-exa").innerText()).resolves.toContain(
      "Desligado",
    );
    await context.close();
  },
  300_000,
);

teamTest(
  "time: o membro conecta o OAuth dinâmico que o admin ligou",
  async () => {
    const { context, page } = await newPage(memberState);
    const external = abortExternal(context);
    await page.goto(`${BASE}/connections`, {
      waitUntil: "domcontentloaded",
    });
    await page.goto(`${BASE}/connections/notion`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByRole("button", { name: /^Conectar/ })
      .first()
      .click();
    const url = await waitForExternal(page, external, (one) =>
      one.includes("mcp.notion.com"),
    );
    if (!url) {
      console.log(
        `MEMBER_STATE ${page.url()}\n${(await page.locator("body").innerText()).slice(0, 1500)}`,
      );
    }
    expect(url).toContain("mcp.notion.com");
    await context.close();
  },
  300_000,
);

/*
 * The app-of-chave press below is the one defect that still reproduces on 32ec3213. It stays
 * skipped rather than asserted on the wrong screen: a test that requires "Conta compartilhada"
 * would have to be rewritten when the screen is fixed. Enable it after the fix; its steps are the
 * acceptance criteria.
 */
teamTest(
  "time: Conectar num OAuth com cliente do admin abre a configuração do OAuth",
  async () => {
    const { context, page } = await newPage(adminState);
    await addServer(context, "gmail-mcp");
    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByTestId("plugin-gmail-mcp")
      .getByRole("button", { name: /^(Conectar|Configurar)$/ })
      .click();
    await page.waitForURL(/\/connections\/gmail-mcp$/, { timeout: 60_000 });
    await page
      .getByText("O cliente OAuth está faltando.", { exact: false })
      .first()
      .waitFor({ timeout: 60_000 });
    await expect(
      page
        .getByText("O cliente OAuth está faltando.", { exact: false })
        .count(),
    ).resolves.toBeGreaterThan(0);
    await page
      .getByRole("button", { name: "Configurar", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("dialog").getByText("ID do cliente").count(),
    ).resolves.toBe(1);
    await expect(
      page.getByRole("dialog").getByText("Segredo do cliente").count(),
    ).resolves.toBe(1);
    await context.close();
  },
  300_000,
);

teamTest(
  "time: Configurar num app de chave abre a página do admin com o token",
  async () => {
    const { context, page } = await newPage(adminState);
    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    const row = page.getByTestId("plugin-exa-authenticated");
    await expect(row.innerText()).resolves.toContain("Configurar");
    await row.getByRole("button", { name: "Configurar", exact: true }).click();
    await page.waitForURL(/\/admin\/plugins\/exa-authenticated$/, {
      timeout: 60_000,
    });
    await page.getByText("Token de acesso").first().waitFor({
      timeout: 60_000,
    });
    await context.close();
  },
  300_000,
);

teamTest(
  "time: o aviso de app OAuth sem cliente sai em português para o admin",
  async () => {
    const { context, page } = await newPage(adminState);
    await addServer(context, "gmail-mcp");
    await page.goto(`${BASE}/admin/plugins`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByTestId("plugin-gmail-mcp")
      .getByRole("button", { name: /^(Conectar|Configurar)$/ })
      .click();
    await page.waitForURL(/\/connections\/gmail-mcp$/, { timeout: 60_000 });
    await page
      .getByText("O cliente OAuth está faltando.", { exact: false })
      .first()
      .waitFor({ timeout: 60_000 });
    await expect(
      page
        .getByText("O cliente OAuth está faltando.", { exact: false })
        .count(),
    ).resolves.toBeGreaterThan(0);
    await expect(
      page.getByText(/Ask an admin|isn't set up yet/).count(),
    ).resolves.toBe(0);
    await context.close();
  },
  300_000,
);
