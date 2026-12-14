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
 * The knowledge base (S2) against its API, while the screen is still being built.
 *
 * The server lives in the `vertice-s2` worktree; `run.ts` accepts E2E_SERVER_ROOT and runs the
 * migrations and the API from there. On a checkout without the S2 server the capability is false
 * and these tests skip, so main stays green until the server lands.
 *
 * The screen-dependent flows are at the bottom as explicit skips, with the reason. The HTTP
 * contract has no search route: search is the `search_knowledge` tool and resolves the same actor
 * scope that returns 404 here; the server's scope tests cover the tool itself.
 */
const BASE = e2eConfig.baseURL;
const RUN = Date.now().toString(36);
const SECOND_EMAIL = `sentinel.s2.${RUN}@turno.local`;
const SECOND_NAME = "Sentinel S2";
const SECOND_PASSWORD = e2eConfig.inviteePassword;

type Capabilities = { knowledge?: boolean };
/** The app and its proxy can still be warming; an empty answer here is not "no knowledge". */
const capabilities = await (async (): Promise<Capabilities | null> => {
  for (let attempt = 0; attempt < 60; attempt++) {
    const body = (await fetch(`${BASE}/api/capabilities`, {
      signal: AbortSignal.timeout(2_000),
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)) as Capabilities | null;
    if (typeof body?.knowledge === "boolean") return body;
    await Bun.sleep(500);
  }
  return null;
})();
const HAS_KNOWLEDGE = capabilities?.knowledge === true;

const PERSONAL_NAME = `Base pessoal E2E ${RUN}`;
const COMPANY_NAME = `Base da empresa E2E ${RUN}`;
const UI_BASE_NAME = `Base da tela E2E ${RUN}`;
const TXT = {
  name: "nota.txt",
  type: "text/plain",
  text: "A base de conhecimento do teste E2E. Sentinel.",
};
const CSV = {
  name: "tabela.csv",
  type: "text/csv",
  text: "nome,valor\nAlpha,1\nBeta,2\n",
};

// biome-ignore lint/suspicious/noExplicitAny: the body is JSON from the API under test, read field by field.
type ApiResponse = { status: number; body: any };
type CallInit = {
  method?: string;
  json?: unknown;
  file?: { name: string; type: string; text: string };
};

let browser: Browser;
let adminContext: BrowserContext;
let adminPage: Page;
let secondContext: BrowserContext;
let secondPage: Page;
let personalBaseId = "";
let companyBaseId = "";
let txtDocumentId = "";
let csvDocumentId = "";

async function call(
  page: Page,
  path: string,
  init: CallInit = {},
): Promise<ApiResponse> {
  return page.evaluate(
    async ({ base, path, init }) => {
      const headers: Record<string, string> = {};
      let body: BodyInit | undefined;
      if (init.json !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(init.json);
      }
      if (init.file) {
        const form = new FormData();
        form.append(
          "file",
          new File([init.file.text], init.file.name, { type: init.file.type }),
        );
        body = form;
      }
      const response = await fetch(`${base}${path}`, {
        method: init.method ?? "GET",
        headers,
        ...(body === undefined ? {} : { body }),
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      return { status: response.status, body: parsed };
    },
    { base: BASE, path, init },
  );
}

async function waitForReady(page: Page, baseId: string) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const response = await call(page, `/api/knowledge/bases/${baseId}`);
    if (response.status !== 200) {
      throw new Error(
        `The base stopped answering: ${response.status} ${JSON.stringify(response.body)}`,
      );
    }
    const base = response.body.base as {
      documents: number;
      ready: number;
      failed: number;
    };
    if (base.failed > 0) {
      throw new Error(`A document failed: ${JSON.stringify(response.body)}`);
    }
    if (base.documents >= 2 && base.ready >= 2) return response.body.base;
    await Bun.sleep(500);
  }
  const last = await call(page, `/api/knowledge/bases/${baseId}`);
  throw new Error(
    `The base did not reach ready in 90s: ${JSON.stringify(last.body)}`,
  );
}

async function contextFor(): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: e2eConfig.desktop,
    colorScheme: "light",
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
  });
  return context;
}

beforeAll(async () => {
  // On a checkout without the S2 server there is nothing to set up; the tests skip below.
  if (!HAS_KNOWLEDGE) return;
  if (!e2eConfig.adminPassword) {
    throw new Error(
      "E2E_ADMIN_PASSWORD is empty. e2e/run.ts sets it; do not run this file directly.",
    );
  }
  browser = await chromium.launch({ headless: true });
  adminContext = await contextFor();
  adminPage = await adminContext.newPage();
  adminPage.setDefaultTimeout(120_000);
  await signIn(adminPage, e2eConfig.adminEmail, e2eConfig.adminPassword);
  // The admin screens are behind first run, like the member's below; Admin > People otherwise
  // redirects to the onboarding before the Invite button exists.
  await adminPage.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });

  // A second person, created through the real invitation flow. The knowledge API needs a member
  // who is not the owner, which is the whole point of the isolation check.
  const inviteLink = await createInvite(adminPage, SECOND_EMAIL);
  secondContext = await contextFor();
  secondPage = await secondContext.newPage();
  secondPage.setDefaultTimeout(120_000);
  await acceptInvite(secondPage, inviteLink, SECOND_NAME, SECOND_PASSWORD);
  await signIn(secondPage, SECOND_EMAIL, SECOND_PASSWORD);
  // The member's screens are behind first run; the API tests do not need this, the UI test does.
  const later = secondPage.getByRole("button", { name: "Terminar depois" });
  await later.waitFor({ timeout: 15_000 });
  await later.click();
  await secondPage.getByRole("button", { name: /Ir para o Turno/ }).click();
  await secondPage.waitForTimeout(800);
}, 300_000);

afterAll(async () => {
  await secondContext?.close().catch(() => {});
  await adminContext?.close().catch(() => {});
  await browser?.close().catch(() => {});
});

test.skipIf(!HAS_KNOWLEDGE)(
  "cria base pessoal, envia TXT e CSV e espera ready",
  async () => {
    const created = await call(adminPage, "/api/knowledge/bases", {
      method: "POST",
      json: { name: PERSONAL_NAME, scope: "person" },
    });
    expect(created.status).toBe(201);
    expect(created.body.base.scope).toBe("person");
    expect(created.body.base.role).toBe("owner");
    personalBaseId = created.body.base.id;

    const txt = await call(
      adminPage,
      `/api/knowledge/bases/${personalBaseId}/documents`,
      { method: "POST", file: TXT },
    );
    expect(txt.status).toBe(201);
    txtDocumentId = txt.body.document.id;

    const csv = await call(
      adminPage,
      `/api/knowledge/bases/${personalBaseId}/documents`,
      { method: "POST", file: CSV },
    );
    expect(csv.status).toBe(201);
    csvDocumentId = csv.body.document.id;

    const ready = await waitForReady(adminPage, personalBaseId);
    expect(ready.documents).toBe(2);
    expect(ready.ready).toBe(2);
    expect(ready.failed).toBe(0);

    const documents = await call(
      adminPage,
      `/api/knowledge/bases/${personalBaseId}/documents`,
    );
    expect(documents.status).toBe(200);
    expect(
      documents.body.documents.map(
        (document: { status: string }) => document.status,
      ),
    ).toEqual(["ready", "ready"]);
  },
  120_000,
);

test.skipIf(!HAS_KNOWLEDGE)(
  "outra pessoa não vê nem alcança a base pessoal (a busca usa o mesmo escopo)",
  async () => {
    const list = await call(secondPage, "/api/knowledge/bases");
    expect(list.status).toBe(200);
    expect(
      list.body.bases.map((base: { id: string }) => base.id),
    ).not.toContain(personalBaseId);

    const get = await call(
      secondPage,
      `/api/knowledge/bases/${personalBaseId}`,
    );
    expect(get.status).toBe(404);
    expect(get.body.error.code).toBe("knowledge.base_not_found");

    const documents = await call(
      secondPage,
      `/api/knowledge/bases/${personalBaseId}/documents`,
    );
    expect(documents.status).toBe(404);

    const upload = await call(
      secondPage,
      `/api/knowledge/bases/${personalBaseId}/documents`,
      { method: "POST", file: { ...TXT, name: "intruso.txt" } },
    );
    expect(upload.status).toBe(404);
  },
  60_000,
);

test.skipIf(!HAS_KNOWLEDGE)(
  "pessoa sem admin recebe 403 ao ligar base da empresa a um agente",
  async () => {
    const company = await call(adminPage, "/api/knowledge/bases", {
      method: "POST",
      json: { name: COMPANY_NAME, scope: "company" },
    });
    expect(company.status).toBe(201);
    expect(company.body.base.scope).toBe("company");
    companyBaseId = company.body.base.id;

    const bind = await call(
      secondPage,
      `/api/knowledge/agents/agent-s2-${RUN}/bases`,
      { method: "PUT", json: { baseIds: [companyBaseId] } },
    );
    expect(bind.status).toBe(403);
    expect(bind.body.error.code).toBe("knowledge.forbidden");

    const create = await call(secondPage, "/api/knowledge/bases", {
      method: "POST",
      json: { name: "Tentativa", scope: "company" },
    });
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe("knowledge.admin_required");
  },
  60_000,
);

test.skipIf(!HAS_KNOWLEDGE)(
  "apagar documento e base some de vez da lista",
  async () => {
    const deletedDocument = await call(
      adminPage,
      `/api/knowledge/documents/${txtDocumentId}`,
      { method: "DELETE" },
    );
    expect(deletedDocument.status).toBe(204);

    const documents = await call(
      adminPage,
      `/api/knowledge/bases/${personalBaseId}/documents`,
    );
    expect(
      documents.body.documents.map((document: { id: string }) => document.id),
    ).not.toContain(txtDocumentId);

    const deletedBase = await call(
      adminPage,
      `/api/knowledge/bases/${personalBaseId}`,
      { method: "DELETE" },
    );
    expect(deletedBase.status).toBe(204);

    const list = await call(adminPage, "/api/knowledge/bases");
    expect(
      list.body.bases.map((base: { id: string }) => base.id),
    ).not.toContain(personalBaseId);

    const get = await call(adminPage, `/api/knowledge/bases/${personalBaseId}`);
    expect(get.status).toBe(404);

    const csv = await call(
      adminPage,
      `/api/knowledge/documents/${csvDocumentId}`,
    );
    expect(csv.status).toBe(404);
  },
  60_000,
);

test.skipIf(!HAS_KNOWLEDGE)(
  "tela de Conhecimento: criar base, enviar arquivo e ver o estado ready",
  async () => {
    await adminPage.goto(`${BASE}/settings/knowledge`, {
      waitUntil: "domcontentloaded",
    });
    await adminPage
      .getByRole("button", { name: "Nova base", exact: true })
      .click();
    const dialog = adminPage.locator('[role="dialog"]').last();
    await dialog.locator("#knowledge-base-name").fill(UI_BASE_NAME);
    await dialog
      .getByRole("button", { name: "Criar base", exact: true })
      .click();
    await adminPage
      .getByRole("heading", { name: UI_BASE_NAME, level: 1 })
      .waitFor({ timeout: 15_000 });

    await adminPage
      .locator('input[type="file"]')
      .first()
      .setInputFiles([
        {
          name: "nota-tela.txt",
          mimeType: "text/plain",
          buffer: Buffer.from(
            "A base criada pela tela do teste E2E. Sentinel.",
          ),
        },
        {
          name: "tabela-tela.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("nome,valor\nAlpha,1\nBeta,2\n"),
        },
      ]);

    await adminPage
      .getByText("nota-tela.txt", { exact: true })
      .waitFor({ timeout: 15_000 })
      .catch(async () => {
        const text = (await adminPage.locator("body").innerText()).slice(-1800);
        throw new Error(`The upload did not reach the list. Text: ${text}`);
      });

    // The worker turns both queued documents ready; the chip says "Pronto" once each.
    await adminPage
      .waitForFunction(
        () =>
          [...document.querySelectorAll("span")].filter(
            (element) => element.textContent?.trim() === "Pronta",
          ).length >= 2,
        null,
        { timeout: 90_000 },
      )
      .catch(async () => {
        const text = (await adminPage.locator("body").innerText()).slice(-2200);
        throw new Error(
          `The two documents did not become ready. Text: ${text}`,
        );
      });
    expect(
      await adminPage
        .getByText("nota-tela.txt", { exact: true })
        .first()
        .isVisible(),
    ).toBe(true);
    expect(
      await adminPage
        .getByText("tabela-tela.csv", { exact: true })
        .first()
        .isVisible(),
    ).toBe(true);
  },
  150_000,
);

test.skipIf(!HAS_KNOWLEDGE)(
  "tela de Conhecimento: busca em palavras e base da empresa no agente (escopo)",
  async () => {
    expect(companyBaseId).not.toBe("");
    await adminPage.goto(`${BASE}/settings/knowledge/${companyBaseId}`, {
      waitUntil: "domcontentloaded",
    });
    await adminPage
      .getByRole("heading", { name: COMPANY_NAME, level: 1 })
      .waitFor({ timeout: 10_000 });
    await adminPage
      .getByRole("button", { name: "Mais ações desta base", exact: true })
      .click();
    await adminPage
      .getByRole("menuitem", { name: "Mudar a busca", exact: true })
      .click();
    const searchDialog = adminPage.locator('[role="dialog"]').last();
    await searchDialog
      .getByRole("heading", { name: "Busca nesta base", exact: true })
      .waitFor({ timeout: 10_000 });
    expect(
      await searchDialog
        .getByText(/só por palavras/i)
        .first()
        .isVisible(),
    ).toBe(true);
    await searchDialog
      .getByRole("button", { name: "Fechar", exact: true })
      .first()
      .click();

    await adminPage.goto(`${BASE}/bots/assistente/knowledge`, {
      waitUntil: "domcontentloaded",
    });
    await adminPage
      .getByText("Bases da empresa", { exact: true })
      .waitFor({ timeout: 10_000 });
    const adminOnly = adminPage.getByText(
      /Só administradores ligam bases da empresa/,
    );
    await adminOnly.waitFor({ timeout: 10_000 });
    expect(await adminOnly.isVisible()).toBe(true);
    // The list is its own query; wait for the row before asking about its checkbox, so a slow
    // machine is not read as a missing base.
    await adminPage
      .getByText(COMPANY_NAME, { exact: true })
      .first()
      .waitFor({ timeout: 60_000 });
    const give = adminPage.getByRole("checkbox", {
      name: `Liberar ${COMPANY_NAME} para este agente`,
    });
    if ((await give.getAttribute("aria-checked")) !== "true")
      await give.click();
    await adminPage
      .getByRole("button", { name: "Salvar", exact: true })
      .click();
    await adminPage
      .getByText("Conhecimento atualizado.", { exact: true })
      .waitFor({ timeout: 10_000 });

    // The member reaches the same page but cannot change the binding.
    await secondPage.goto(`${BASE}/bots/assistente/knowledge`, {
      waitUntil: "domcontentloaded",
    });
    await secondPage.waitForTimeout(1_200);
    expect(
      await secondPage
        .getByRole("button", { name: "Salvar", exact: true })
        .count(),
    ).toBe(0);
    const note = secondPage.getByText(
      /Só um administrador libera bases da empresa/,
    );
    const alert = secondPage.locator('[role="alert"]');
    if ((await note.count()) === 0 && (await alert.count()) === 0) {
      throw new Error(
        `The member page showed neither the scope note nor an alert: ${(
          await secondPage.locator("body").innerText()
        ).slice(-1800)}`,
      );
    }
  },
  180_000,
);
