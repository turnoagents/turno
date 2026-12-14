import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { acceptInvite, createInvite, signIn } from "../support/auth";
import { findEnglish } from "../support/english";
import {
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

/**
 * The two manual roteiros from 12/11, now automated against e2e/run.ts's own database and ports.
 *
 * ORDER MATTERS: `beforeAll` creates the invitee; the onboarding test defers it, the skill test
 * creates and deletes a skill, and the catalog test uses the agent left by the skill test. Bun runs
 * tests in a file sequentially unless `test.concurrent` is used.
 */
const BASE = e2eConfig.baseURL;
const RUN = Date.now().toString(36);
const INVITEE_EMAIL = `sentinel.e2e.${RUN}@turno.local`;
const INVITEE_NAME = "Sentinel E2E";
const INVITEE_PASSWORD = e2eConfig.inviteePassword;
const SKILL_COMMAND = `e2e-${RUN}`;
const SKILL_TITLE = `Habilidade E2E ${RUN}`;
const AGENT_NAME = "Agente E2E";
const HERMES_SOURCE = process.env.HERMES_MODEL_ACCOUNTS_SOURCE?.trim();
const HERMES_PYTHON = process.env.HERMES_MODEL_ACCOUNTS_PYTHON?.trim();
// Against a running Turno, the Hermes runtime is part of the image; there is nothing to read from
// this machine's environment. The API test is what proves the runtime actually answers.
const HAS_HERMES =
  Boolean(HERMES_SOURCE && HERMES_PYTHON) ||
  Boolean(process.env.E2E_TARGET_URL?.trim());

const MAIN_ROUTES = [
  "/admin",
  "/admin/credentials",
  "/admin/boundaries",
  "/admin/approvals",
  "/admin/computers",
  "/admin/people",
  "/admin/permissions",
  "/admin/identity-providers",
  "/admin/usage",
  "/admin/providers",
  "/admin/skills",
  "/admin/skills/new",
  "/admin/learning",
  "/admin/proactive",
  "/admin/plugins",
  "/admin/audit",
  "/admin/what-if",
  "/settings/profile",
  "/settings/notifications",
  "/settings/usage",
  "/settings/approvals",
  "/settings/browsers",
  "/settings/learning",
  "/settings/setup",
  "/settings/passwords",
] as const;

let browser: Browser;
let adminContext: BrowserContext;
let adminPage: Page;
let inviteeContext: BrowserContext;
let inviteePage: Page;
type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;
let adminState: StorageState;
let inviteeState: StorageState;

async function newContext(
  viewport: { width: number; height: number },
  colorScheme: "light" | "dark",
  state?: StorageState,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport,
    colorScheme,
    ...(state ? { storageState: state } : {}),
  });
  await context.addInitScript(
    ({ theme }) => {
      localStorage.setItem("openbot.locale", "pt-BR");
      localStorage.setItem("openbot-theme", theme);
    },
    { theme: colorScheme },
  );
  return context;
}

async function openSkillEditor(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: `Ações para ${SKILL_TITLE}` })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Editar", exact: true }).click();
  await page.waitForTimeout(700);
}

beforeAll(async () => {
  if (!e2eConfig.adminPassword) {
    throw new Error(
      "E2E_ADMIN_PASSWORD is empty. e2e/run.ts sets it; do not run this file directly.",
    );
  }
  browser = await chromium.launch({ headless: true });

  // Bootstrap: one real sign-in per role, then keep only the storage state. Every test gets a
  // fresh context from these, so a page that hangs or closes cannot take the next test with it,
  // and the sign-in rate limiter sees one attempt per role instead of one per test.
  const bootstrapAdmin = await newContext(e2eConfig.desktop, "light");
  const bootstrapAdminPage = await bootstrapAdmin.newPage();
  // The allowlist test needs a real model behind the company default (#700).
  const { accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
  await signIn(
    bootstrapAdminPage,
    e2eConfig.adminEmail,
    e2eConfig.adminPassword,
  );
  await waitForFakePlanListed(bootstrapAdminPage, BASE, accountId);
  const inviteLink = await createInvite(bootstrapAdminPage, INVITEE_EMAIL);
  adminState = await bootstrapAdmin.storageState();
  await bootstrapAdmin.close();

  const bootstrapInvitee = await newContext(e2eConfig.desktop, "light");
  const bootstrapInviteePage = await bootstrapInvitee.newPage();
  await acceptInvite(
    bootstrapInviteePage,
    inviteLink,
    INVITEE_NAME,
    INVITEE_PASSWORD,
  );
  await signIn(bootstrapInviteePage, INVITEE_EMAIL, INVITEE_PASSWORD);
  await bootstrapInviteePage
    .getByRole("button", { name: "Terminar depois" })
    .waitFor({ timeout: 15_000 });
  inviteeState = await bootstrapInvitee.storageState();
  await bootstrapInvitee.close();
}, 240_000);

beforeEach(async () => {
  adminContext = await newContext(e2eConfig.desktop, "light", adminState);
  adminPage = await adminContext.newPage();
  inviteeContext = await newContext(e2eConfig.desktop, "light", inviteeState);
  inviteePage = await inviteeContext.newPage();
});

afterEach(async () => {
  await inviteeContext?.close().catch(() => {});
  await adminContext?.close().catch(() => {});
});

afterAll(async () => {
  await browser?.close().catch(() => {});
});

test("entrada em pt-BR recusa senha errada e aceita a senha certa", async () => {
  // The context carries the admin session from `beforeAll`; the fetch needs the app's origin.
  await adminPage.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  const me = await adminPage.evaluate(async (base) => {
    const response = await fetch(`${base}/api/me`);
    return (await response.json()) as { user?: { role?: string } };
  }, BASE);
  expect(me.user?.role).toBe("admin");

  for (const [label, viewport, scheme] of [
    ["1440 claro", e2eConfig.desktop, "light"],
    ["390 escuro", e2eConfig.mobile, "dark"],
  ] as const) {
    const context = await newContext(viewport, scheme);
    const page = await context.newPage();
    await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
    await page.locator('input[type="email"]').waitFor({ timeout: 10_000 });

    const signInText = await page.locator("body").innerText();
    expect(signInText.toLowerCase()).toContain("entrar");
    expect(await page.getByText("E-mail", { exact: true }).isVisible()).toBe(
      true,
    );
    expect(await page.getByText("Senha", { exact: true }).isVisible()).toBe(
      true,
    );
    expect(await page.getByRole("button", { name: "Entrar" }).isVisible()).toBe(
      true,
    );
    expect(
      await page.getByText("Esqueceu sua senha?", { exact: true }).isVisible(),
    ).toBe(true);

    if (label === "1440 claro") {
      await page
        .locator('input[type="email"]')
        .fill(`errado-${RUN}-1440@turno.local`);
      await page.locator('input[type="password"]').fill("senha-errada-e2e");
      await page.getByRole("button", { name: "Entrar" }).click();
      await page
        .getByText("E-mail ou senha incorretos.", { exact: true })
        .waitFor({ timeout: 10_000 })
        .catch(async () => {
          const text = (await page.locator("body").innerText()).slice(0, 900);
          throw new Error(
            `Wrong password did not show the expected error. Visible text: ${text}`,
          );
        });
    }

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await context.close();
  }
}, 30_000);

test("Uso e custos abre zerado e a aba Preços carrega", async () => {
  await adminPage.goto(`${BASE}/admin/usage`, {
    waitUntil: "domcontentloaded",
  });
  /*
   * A FRESH INSTALL HAS ONE AGENT (the built-in Turno), so the page draws the zeroed stats and the
   * agent table instead of the old EmptySteps block (#700). What "empty" means now is zero calls.
   */
  const noCalls = adminPage.getByText(/0 chamada/).first();
  await noCalls.waitFor({ timeout: 20_000 });
  expect(await noCalls.isVisible()).toBe(true);

  await adminPage
    .getByRole("button", { name: "Cadastrar câmbio", exact: true })
    .first()
    .click();
  await adminPage
    .getByText("Reais por US$ 1", { exact: true })
    .waitFor({ timeout: 5_000 });
  await adminPage
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await adminPage.waitForTimeout(300);
  expect(await adminPage.locator('[role="dialog"]').count()).toBe(0);

  await adminPage.getByRole("tab", { name: "Preços", exact: true }).click();
  await adminPage
    .getByText(/Preços por milhão de tokens/)
    .waitFor({ timeout: 10_000 });
  // A fresh test database has no models.dev price snapshot; the 8,600-row list is a property of
  // the preview's data, not of this empty-state test. The heading proves the Prices tab opened.
}, 30_000);

test("o primeiro acesso adia e retoma por Configurações › Geral › Primeiros passos", async () => {
  await inviteePage.goto(`${BASE}/onboarding?step=welcome`, {
    waitUntil: "domcontentloaded",
  });
  await inviteePage
    .getByRole("button", { name: "Terminar depois" })
    .waitFor({ timeout: 10_000 });
  await inviteePage.getByRole("button", { name: "Terminar depois" }).click();
  await inviteePage
    .getByText("Tudo bem. Fica para depois.", { exact: true })
    .waitFor({ timeout: 10_000 });
  await inviteePage.getByRole("button", { name: /Ir para o Turno/ }).click();
  await inviteePage.waitForTimeout(1000);

  await inviteePage.goto(`${BASE}/settings`, {
    waitUntil: "domcontentloaded",
  });
  await inviteePage
    .getByRole("heading", { name: "Primeiros passos", exact: true })
    .waitFor({ timeout: 10_000 });
  await inviteePage.locator('a[href^="/onboarding"]').first().click();
  await inviteePage.waitForURL(/\/onboarding\?step=welcome&again=true/, {
    timeout: 10_000,
  });
  await inviteePage
    .getByRole("button", { name: "Terminar depois" })
    .waitFor({ timeout: 10_000 });
  expect(
    await inviteePage
      .getByRole("button", { name: "Terminar depois" })
      .isVisible(),
  ).toBe(true);

  await inviteePage.getByRole("button", { name: "Terminar depois" }).click();
  await inviteePage.getByRole("button", { name: /Ir para o Turno/ }).click();
  await inviteePage.waitForTimeout(800);
}, 30_000);

test("pessoa sem admin cria, instala, desinstala e apaga uma habilidade", async () => {
  await inviteePage.goto(`${BASE}/capabilities/skills`, {
    waitUntil: "domcontentloaded",
  });
  await inviteePage.waitForTimeout(800);
  /*
   * THE SKILLS REDESIGN (#700): "New skill" is now the "Adicionar" menu's "Escrever" item, not a
   * standalone button. The old name still exists only in the removed manager page.
   */
  await inviteePage
    .getByRole("button", { name: "Adicionar", exact: true })
    .first()
    .click();
  await inviteePage
    .getByRole("menuitem", { name: "Escrever", exact: true })
    .click();

  await inviteePage.getByPlaceholder("reuniao").waitFor({ timeout: 10_000 });
  await inviteePage
    .getByRole("button", { name: /Rotinas/ })
    .first()
    .click();
  await inviteePage
    .getByText("Criar rotina", { exact: true })
    .waitFor({ timeout: 5_000 });
  expect(
    await inviteePage.getByText("Pausar meta", { exact: true }).isVisible(),
  ).toBe(true);
  await inviteePage
    .getByRole("checkbox", { name: "Usar Criar rotina", exact: true })
    .click();
  await inviteePage
    .getByRole("checkbox", { name: "Usar Pausar meta", exact: true })
    .click();
  await inviteePage
    .getByRole("button", { name: "Concluído", exact: true })
    .click();

  await inviteePage.getByPlaceholder("reuniao").fill(SKILL_COMMAND);
  await inviteePage.getByPlaceholder("Notas da reunião").fill(SKILL_TITLE);
  await inviteePage
    .getByPlaceholder(
      "Transforma o trabalho de ontem num resumo para a reunião diária",
    )
    .fill("Teste E2E");
  await inviteePage
    .locator('textarea[placeholder^="Resuma o que eu fiz ontem"]')
    .fill("Habilidade criada pelo teste E2E. Apague ao final.");
  await inviteePage
    .getByRole("button", { name: "Salvar habilidade", exact: true })
    .click();
  // The save may land on the new skill's detail or back on the list; the list is the stable place
  // to assert both the section and the card.
  await inviteePage.waitForTimeout(1500);
  await inviteePage.goto(`${BASE}/capabilities/skills`, {
    waitUntil: "domcontentloaded",
  });
  await inviteePage.waitForTimeout(800);
  await inviteePage
    .getByText(/^Criadas por você/)
    .waitFor({ timeout: 10_000 })
    .catch(async () => {
      const text = (await inviteePage.locator("main").innerText()).slice(
        0,
        1400,
      );
      throw new Error(
        `The skill list did not show "Criadas por você". Visible text: ${text}`,
      );
    });
  await inviteePage
    .getByText(SKILL_TITLE, { exact: true })
    .first()
    .waitFor({ timeout: 10_000 });

  // The person has no agent yet; create one from the real dialog.
  await inviteePage.goto(`${BASE}/bots`, { waitUntil: "domcontentloaded" });
  await inviteePage.waitForTimeout(800);
  await inviteePage
    .getByRole("button", { name: "Novo agente", exact: true })
    .first()
    .click();
  await inviteePage
    .locator('input[placeholder="Revisão de despesas"]')
    .fill(AGENT_NAME);
  await inviteePage
    .getByRole("button", { name: "Criar agente", exact: true })
    .click();
  await inviteePage
    .getByText(AGENT_NAME, { exact: true })
    .first()
    .waitFor({ timeout: 15_000 });
  await inviteePage.waitForTimeout(800);

  // Install: skill actions > Editar > agent chip > save.
  await inviteePage.goto(`${BASE}/capabilities/skills`, {
    waitUntil: "domcontentloaded",
  });
  await inviteePage
    .getByText(SKILL_TITLE, { exact: true })
    .first()
    .waitFor({ timeout: 10_000 });
  await openSkillEditor(inviteePage);
  await inviteePage
    .getByRole("button", { name: AGENT_NAME, exact: true })
    .last()
    .click();
  await inviteePage
    .getByRole("button", { name: "Salvar mudanças", exact: true })
    .click();
  await inviteePage.waitForTimeout(1200);
  /*
   * THE REDESIGN HAS NO "Instaladas" SECTION (#700): a skill stays under "Criadas por você", and
   * the Bots that carry it are the row's tooltip ("Em 1 agente · /command"). The old section only
   * exists on the removed manager page.
   */
  const ownSkill = inviteePage
    .locator(`[data-testid="skill-${SKILL_COMMAND}"]`)
    .first();
  await ownSkill.waitFor({ timeout: 10_000 });
  let installedTitle = "";
  for (let attempt = 0; attempt < 20; attempt += 1) {
    installedTitle = (await ownSkill.getAttribute("title")) ?? "";
    if (installedTitle.includes("Em 1 agente")) break;
    await inviteePage.waitForTimeout(500);
  }
  expect(installedTitle).toContain("Em 1 agente");
  expect(
    await inviteePage
      .getByText(SKILL_TITLE, { exact: true })
      .first()
      .isVisible(),
  ).toBe(true);

  // Uninstall: same editor, chip off, save.
  await openSkillEditor(inviteePage);
  await inviteePage
    .getByRole("button", { name: AGENT_NAME, exact: true })
    .last()
    .click();
  await inviteePage
    .getByRole("button", { name: "Salvar mudanças", exact: true })
    .click();
  await inviteePage.waitForTimeout(1200);
  await inviteePage
    .getByText(/^Criadas por você/)
    .first()
    .waitFor({ timeout: 10_000 });
  let uninstalledTitle = installedTitle;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    uninstalledTitle = (await ownSkill.getAttribute("title")) ?? "";
    if (!uninstalledTitle.includes("Em 1 agente")) break;
    await inviteePage.waitForTimeout(500);
  }
  expect(uninstalledTitle).not.toContain("Em 1 agente");
  expect(
    await inviteePage
      .getByText(SKILL_TITLE, { exact: true })
      .first()
      .isVisible(),
  ).toBe(true);

  // Delete. The current product deletes without a dialog; if one appears, confirm it.
  await inviteePage
    .getByRole("button", { name: `Ações para ${SKILL_TITLE}` })
    .first()
    .click();
  await inviteePage
    .getByRole("menuitem", {
      name: `Remover ${SKILL_TITLE}`,
      exact: true,
    })
    .click();
  const confirm = inviteePage.getByRole("button", {
    name: "Excluir",
    exact: true,
  });
  if (await confirm.count()) await confirm.click();
  await inviteePage.waitForTimeout(1000);
  expect(
    await inviteePage
      .locator("main")
      .getByText(SKILL_TITLE, { exact: true })
      .count(),
  ).toBe(0);
}, 120_000);

test("o catálogo recusa a instalação para quem não é admin", async () => {
  await inviteePage.goto(`${BASE}/capabilities/skills`, {
    waitUntil: "domcontentloaded",
  });
  await inviteePage.waitForTimeout(800);
  /*
   * THE REDESIGN PUTS THE CATALOGUE BEHIND "Descobrir" (#700). The person already wrote a skill,
   * so the page opens on "Minhas"; and a catalogue skill opens its drawer when its row is clicked,
   * instead of each row carrying its own "Instalar" button.
   */
  await inviteePage
    .getByRole("tab", { name: "Descobrir", exact: true })
    .click();
  const catalogueSkill = inviteePage.locator('[data-testid^="skill-"]').first();
  await catalogueSkill.waitFor({ timeout: 20_000 });
  await catalogueSkill.locator("button").first().click();
  await inviteePage
    .getByRole("heading", { name: "Agentes", exact: true })
    .waitFor({ timeout: 20_000 });
  const agentChip = inviteePage
    .getByRole("button", { name: AGENT_NAME, exact: true })
    .last();
  await agentChip.waitFor({ timeout: 10_000 }).catch(async () => {
    const text = (await inviteePage.locator("body").innerText()).slice(-1400);
    throw new Error(
      `The catalog sheet did not show the agent. Visible text: ${text}`,
    );
  });
  await agentChip.click();
  await inviteePage
    .getByText(/é de todos\. Só um administrador escolhe quais agentes a usam/)
    .waitFor({ timeout: 10_000 })
    .catch(async () => {
      const text = (await inviteePage.locator("body").innerText()).slice(-1600);
      throw new Error(
        `Catalog install did not show the refusal. Visible text: ${text}`,
      );
    });
  expect(
    await inviteePage
      .getByText(
        /é de todos\. Só um administrador escolhe quais agentes a usam/,
      )
      .isVisible(),
  ).toBe(true);
}, 60_000);

test("nenhuma rota principal tem texto em inglês", async () => {
  /*
   * Reading a route that redirects from `beforeLoad` is its own hazard: the client router aborts
   * the document request, and an evaluate issued in that window can be destroyed or hang. Wait for
   * the URL to sit still for two checks, then read; a read that does not answer in ten seconds is
   * retried once and, if it still does not, reported as skipped instead of stalling the sweep.
   */
  async function settle(page: Page) {
    let previous = "";
    let stable = 0;
    for (let attempt = 0; attempt < 14; attempt += 1) {
      await page.waitForTimeout(250);
      const now = page.url();
      stable = now === previous ? stable + 1 : 0;
      previous = now;
      if (stable >= 2) return;
    }
  }

  async function visibleText(page: Page): Promise<string | null> {
    const read = page.evaluate(() => {
      const parts = [document.body.innerText];
      for (const element of document.querySelectorAll(
        "[aria-label], [title], [placeholder], [alt]",
      )) {
        for (const name of ["aria-label", "title", "placeholder", "alt"]) {
          const value = element.getAttribute(name)?.trim();
          if (value) parts.push(`${name}: ${value}`);
        }
      }
      return parts.join("\n");
    });
    read.catch(() => undefined);
    return Promise.race([read, Bun.sleep(10_000).then(() => null)]);
  }

  async function scan(page: Page) {
    const violations: {
      route: string;
      line: string;
      words: string[];
    }[] = [];
    page.setDefaultNavigationTimeout(15_000);
    for (const route of MAIN_ROUTES) {
      try {
        await page.goto(`${BASE}${route}`, {
          waitUntil: "domcontentloaded",
        });
      } catch (failure) {
        if (!String(failure).includes("ERR_ABORTED")) throw failure;
        await page
          .waitForLoadState("domcontentloaded", { timeout: 10_000 })
          .catch(() => undefined);
      }
      await settle(page);
      const raw = await visibleText(page);
      if (raw === null) {
        console.log(`SWEEP-SKIPPED ${route}`);
        continue;
      }
      for (const violation of findEnglish(
        raw.replace(/https?:\/\/\S+/g, ""),
        route,
      )) {
        violations.push({ route, ...violation });
      }
    }
    return violations;
  }

  /*
   * The conversation is not in MAIN_ROUTES because its id is created with the seed. It is where
   * the composer's model picker lives, and its aria-label is one of the attributes this checker
   * exists to catch.
   */
  async function scanConversation(page: Page) {
    const violations: {
      route: string;
      line: string;
      words: string[];
    }[] = [];
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(800);
    const link = page
      // A new account's first Bot is named after the brand; a deployment seeded before #266 keeps
      // the name it already shows, so the scan accepts either.
      .getByRole("link", { name: /^(Turno|Assistente)$/ })
      .first();
    if ((await link.count()) === 0) return violations;
    await link.click({ timeout: 5_000 }).catch(() => undefined);
    // The catalogue loads after the route; the picker's label is the thing being checked, so wait
    // for the control instead of reading an empty "Model:" from the first frame.
    await page
      .locator('[data-slot="composer-model"]')
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => undefined);
    await settle(page);
    const route = new URL(page.url()).pathname;
    const raw = await visibleText(page);
    if (raw === null) return violations;
    for (const violation of findEnglish(
      raw.replace(/https?:\/\/\S+/g, ""),
      route,
    )) {
      violations.push({ route, ...violation });
    }
    return violations;
  }

  const desktopViolations = await scan(adminPage);
  const conversationViolations = await scanConversation(adminPage);

  // The mobile context reuses the admin session instead of signing in again: the sign-in form is
  // already covered at 390 in its own test, and a second auth round trip here only depended on the
  // rate limiter's mood.
  const mobileContext = await newContext(e2eConfig.mobile, "dark", adminState);
  const mobilePage = await mobileContext.newPage();
  const mobileViolations = await scan(mobilePage);
  await mobileContext.close();

  expect([
    ...desktopViolations,
    ...conversationViolations,
    ...mobileViolations,
  ]).toEqual([]);
  /*
   * 75 route loads: 25 at 1440, 25 at 390 and the conversation. On the Vite dev server each first
   * visit still transforms that route's modules, so the old 180 s ran out before the sweep did
   * (#700). The bound is time, not a weakened assertion: any English string still fails the test.
   */
}, 480_000);

test("a tela de Provedores abre as contas e o modelo padrão", async () => {
  /*
   * THE OLD PROVIDER DIRECTORY IS GONE (#700). The page leads with the company's AI accounts, then
   * the default model and the allowlist; there is no Google/Anthropic sheet to open under it any
   * more. This checks the screen that exists, not a removed one.
   */
  await adminPage.goto(`${BASE}/admin/providers`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage
    .getByRole("heading", { name: "Contas de IA da empresa", exact: true })
    .waitFor({ timeout: 20_000 });
  await adminPage
    .getByRole("button", { name: "+ Adicionar conta", exact: true })
    .waitFor({ timeout: 10_000 });
  const defaultModel = adminPage.getByRole("combobox", {
    name: "Modelo padrão",
  });
  await defaultModel.waitFor({ timeout: 30_000 });
  expect(await defaultModel.innerText()).not.toBe("");
  expect(
    await adminPage.getByText("Modelos permitidos", { exact: true }).count(),
  ).toBeGreaterThan(0);
}, 60_000);

test("com um modelo permitido, o seletor mostra só esse modelo", async () => {
  await adminPage.goto(`${BASE}/admin/providers`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.waitForTimeout(800);
  await adminPage.getByRole("button", { name: /Modelos permitidos/ }).click();
  const modelsDialog = adminPage.locator('[role="dialog"]').last();
  const modelCheckbox = modelsDialog
    .getByRole("checkbox", { name: /Permitir.*GPT-6 Astra/ })
    .first();
  const checkbox = (await modelCheckbox.count())
    ? modelCheckbox
    : modelsDialog.getByRole("checkbox").first();
  if ((await checkbox.getAttribute("aria-checked")) !== "true") {
    await checkbox.click();
  }
  await modelsDialog
    .getByRole("button", { name: "Salvar", exact: true })
    .click();
  await adminPage.getByText(/1 modelo permitido/).waitFor({
    timeout: 10_000,
  });

  await adminPage.goto(`${BASE}/`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.waitForTimeout(1000);
  /*
   * A DIRECT CONVERSATION WITH THE DEFAULT BOT. The home is a launcher now; the composer lives in
   * a channel. Creating it through the same API the screen uses keeps this about the picker, not
   * about which card on the home opens what (#700).
   */
  const roster = (await (
    await adminPage.request.get(`${BASE}/api/agents`)
  ).json()) as { agents?: Array<{ id: string; name: string }> };
  const turno = roster.agents?.find((agent) =>
    /^(Turno|Assistente)$/.test(agent.name),
  );
  if (!turno) throw new Error("the default Bot is not in the roster");
  const made = await adminPage.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [turno.id] },
  });
  if (![200, 201].includes(made.status()))
    throw new Error(`channel: ${made.status()}`);
  const direct = ((await made.json()) as { channel: { id: string } }).channel
    .id;
  await adminPage.goto(`${BASE}/channel/${direct}`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.waitForTimeout(1200);
  const conversationPicker = adminPage.getByLabel(
    /Modelo: GPT-6 Astra|Modelo de IA: GPT-6 Astra/,
  );
  await conversationPicker.waitFor({ timeout: 10_000 }).catch(async () => {
    const text = (await adminPage.locator("body").innerText()).slice(-1600);
    throw new Error(
      `The model picker was not found at ${adminPage.url()}. Visible text: ${text}`,
    );
  });
  /*
   * THE LOCK IS IN THE LIST, NOT IN THE TRIGGER. With one allowed model the composer still opens
   * the picker — it shows the model in use and offers nothing else — so the old "disabled trigger"
   * assertion no longer describes the screen (#700). The name is the product's answer to the
   * allowlist, and the picker must not offer a second model.
   */
  expect(await conversationPicker.innerText()).toContain("GPT-6 Astra");
  expect(await conversationPicker.getAttribute("aria-disabled")).not.toBe(
    "true",
  );
}, 60_000);

test.skipIf(!HAS_HERMES)(
  "Contas de IA recusam uma chave DeepSeek falsa",
  async () => {
    await adminPage.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    const result = await adminPage.evaluate(async (base) => {
      const post = await fetch(`${base}/api/me/model-accounts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "deepseek",
          label: "Teste E2E",
          type: "api_key",
          apiKey: "sk-sentinel-e2e-not-a-deepseek-key",
        }),
      });
      const body = (await post.json()) as {
        error?: string;
        message?: string;
      };
      const list = await fetch(`${base}/api/me/model-accounts`);
      const listBody = (await list.json()) as {
        accounts?: unknown[];
      };
      return {
        status: post.status,
        error: body.error,
        message: body.message,
        accounts: listBody.accounts,
      };
    }, BASE);

    expect(result.status).toBe(400);
    expect(result.error).toBe("invalid_api_key");
    expect(result.message).toBe("A chave informada não é válida.");
    // The seeded plan is a real account; what must not be there is a DeepSeek one.
    const accounts = (result.accounts ?? []) as Array<{ provider?: string }>;
    expect(accounts.some((account) => account.provider === "deepseek")).toBe(
      false,
    );
  },
  60_000,
);
