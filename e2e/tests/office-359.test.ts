import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import ExcelJS from "../../server/node_modules/exceljs";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

const BASE = e2eConfig.baseURL;
const SHOTS = process.env.E2E_SHOTS_DIR?.trim() || "/tmp/office-359-capturas";
mkdirSync(SHOTS, { recursive: true });

const run = Date.now().toString(36);

let browser: Browser;
let adminContext: BrowserContext;
let adminPage: Page;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let sheetDocId = "";
let largeDocId = "";
let docDocId = "";
let secretDocId = "";
let e2eProjectId = "";

type Json = {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: JSON from the API under test.
  body: any;
};

async function api(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Json> {
  // The app may still be redirecting after sign-in (fake plan, first run): a navigation in the
  // middle of the fetch destroys the page's context. Wait for the page to settle and ask again.
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiOnce(page, path, init);
    } catch (err) {
      if (
        attempt >= 3 ||
        !String(err).includes("Execution context was destroyed")
      )
        throw err;
      await page.waitForLoadState("domcontentloaded");
    }
  }
}

function apiOnce(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown },
): Promise<Json> {
  return page.evaluate(
    async ({ base, path, init }) => {
      const response = await fetch(`${base}${path}`, {
        method: init.method ?? "GET",
        headers:
          init.body === undefined ? {} : { "content-type": "application/json" },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: response.status, body };
    },
    { base: BASE, path, init },
  );
}

function workbook(rows: Array<[string, number, number]>) {
  const cells: Record<string, { value: string | number }> = {
    A1: { value: "Categoria" },
    B1: { value: "Q1" },
    C1: { value: "Q2" },
    A2: { value: "Total" },
    B2: { value: rows.reduce((sum, row) => sum + row[1], 0) },
    C2: { value: rows.reduce((sum, row) => sum + row[2], 0) },
  };
  rows.forEach((row, index) => {
    cells[`A${index + 3}`] = { value: row[0] };
    cells[`B${index + 3}`] = { value: row[1] };
    cells[`C${index + 3}`] = { value: row[2] };
  });
  return {
    kind: "xlsx" as const,
    activeSheetId: "s1",
    sheets: [
      {
        id: "s1",
        name: "Custos",
        rowCount: rows.length + 3,
        colCount: 3,
        cells,
      },
    ],
  };
}

function documentSnapshot() {
  const blocks = [
    {
      id: "b1",
      type: "heading",
      level: 1,
      text: "Contrato de prestação de serviços",
    },
    {
      id: "b2",
      type: "paragraph",
      text: "Este contrato regula a prestação de serviços de tecnologia entre as partes, com início em 09 de dezembro de 2026.",
    },
    { id: "b3", type: "heading", level: 2, text: "1. Escopo" },
    {
      id: "b4",
      type: "paragraph",
      text: "A contratada prestará serviços de desenvolvimento, manutenção e suporte ao produto Turno, conforme o plano de trabalho anexo.",
    },
    {
      id: "b5",
      type: "bullet_list",
      text: "Desenvolvimento de funcionalidades\nRevisão de código\nSuporte aos canais externos",
      items: [
        "Desenvolvimento de funcionalidades",
        "Revisão de código",
        "Suporte aos canais externos",
      ],
    },
    { id: "b6", type: "heading", level: 2, text: "2. Prazo e pagamento" },
    {
      id: "b7",
      type: "paragraph",
      text: "O prazo de entrega é de 30 dias corridos. O pagamento será feito em parcela única de R$ 11.988,87 após a aceitação.",
    },
    {
      id: "b8",
      type: "paragraph",
      text: "As partes assinam o presente instrumento em duas vias de igual teor.",
    },
  ];
  const html = blocks
    .map((block) =>
      block.type === "heading"
        ? `<h${block.level}>${block.text}</h${block.level}>`
        : block.type === "bullet_list"
          ? `<ul>${(block.items ?? []).map((item) => `<li>${item}</li>`).join("")}</ul>`
          : `<p>${block.text}</p>`,
    )
    .join("");
  return {
    kind: "docx" as const,
    title: "Contrato de prestação de serviços",
    html,
    blocks,
    wordCount: 70,
  };
}

async function createOfficeDoc(
  page: Page,
  fileName: string,
  snapshot: unknown,
  title?: string,
): Promise<string> {
  const created = await api(page, "/api/office/open", {
    method: "POST",
    body: {
      fileId: `e2e-office-${fileName}-${run}`,
      fileName,
      ...(title ? { title } : {}),
      snapshot,
    },
  });
  expect(created.status).toBe(201);
  return created.body.document.id as string;
}

async function openContext(
  viewport: { width: number; height: number },
  theme: "light" | "dark",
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
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  return { context, page };
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function openInMenu(page: Page): Promise<void> {
  const menu = page.locator('[data-slot="office-open-in-menu"]');
  if (!(await menu.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: "Abrir em…" }).click();
  }
  await menu.waitFor({ timeout: 20_000 });
}

async function waitForMenuClosed(page: Page): Promise<void> {
  await page
    .locator('[data-slot="office-open-in-menu"]')
    .waitFor({ state: "hidden", timeout: 20_000 })
    .catch(() => {});
}

async function captureEditor(
  docId: string,
  baseName: string,
  options: { state?: string; only?: Array<[number, number, string]> } = {},
): Promise<void> {
  const sizes =
    options.only ??
    ([
      [1440, 1000, "1440"],
      [390, 900, "390"],
    ] as Array<[number, number, string]>);
  for (const [width, height, suffix] of sizes) {
    for (const theme of ["light", "dark"] as const) {
      for (const locale of ["pt-BR", "en"] as const) {
        const { context, page } = await openContext(
          { width, height },
          theme,
          locale,
        );
        try {
          const query = options.state ? `?state=${options.state}` : "";
          await page.goto(`${BASE}/files/${docId}${query}`, {
            waitUntil: "domcontentloaded",
          });
          await page
            .locator(
              '[data-slot="office-editor-shell"], [data-slot="office-editor-no-access"], [data-slot="office-editor-failed"]',
            )
            .first()
            .waitFor({ timeout: 60_000 });
          await shot(
            page,
            `${baseName}-${suffix}-${theme === "light" ? "claro" : "escuro"}-${locale === "en" ? "en" : "pt"}`,
          );
        } finally {
          await context.close();
        }
      }
    }
  }
}

async function captureState(
  docId: string,
  baseName: string,
  prepare: (page: Page, context: BrowserContext) => Promise<void>,
  expectation: string,
  options: { state?: string; asViewer?: boolean } = {},
): Promise<void> {
  for (const [width, height, suffix] of [
    [1440, 1000, "1440"],
    [390, 900, "390"],
  ] as Array<[number, number, string]>) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: "light",
      storageState: adminState,
    });
    await context.addInitScript(() => {
      localStorage.setItem("openbot.locale", "pt-BR");
      localStorage.setItem("openbot-theme", "light");
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    try {
      const query = options.state ? `?state=${options.state}` : "";
      await page.goto(`${BASE}/files/${docId}${query}`, {
        waitUntil: "domcontentloaded",
      });
      await prepare(page, context);
      await page.locator(expectation).first().waitFor({ timeout: 60_000 });
      await shot(page, `${baseName}-${suffix}-claro-pt`);
    } finally {
      await context.close();
    }
  }
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  adminContext = await browser.newContext();
  adminPage = await adminContext.newPage();
  adminPage.setDefaultTimeout(120_000);
  await signIn(adminPage, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await adminContext.storageState();

  const me = await api(adminPage, "/api/me");
  expect(me.body?.user?.id).toBeTruthy();

  const { accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
  await waitForFakePlanListed(adminPage, BASE, accountId);

  sheetDocId = await createOfficeDoc(
    adminPage,
    `orcamento-${run}.xlsx`,
    workbook([
      ["Infra", 120, 140],
      ["Banco", 250, 280],
      ["Pessoas", 320, 330],
      ["Marketing", 90, 110],
      ["Jurídico", 60, 70],
      ["Produto", 210, 230],
    ]),
    "Orçamento Q1-Q2",
  );
  largeDocId = await createOfficeDoc(
    adminPage,
    `vendas-grande-${run}.xlsx`,
    {
      kind: "xlsx",
      activeSheetId: "s1",
      sheets: [
        {
          id: "s1",
          name: "Vendas",
          rowCount: 50_000,
          colCount: 8,
          cells: {
            A1: { value: "Pedido" },
            B1: { value: "Cliente" },
            C1: { value: "Valor" },
            A2: { value: "119888877" },
            B2: { value: "Cliente Alfa" },
            C2: { value: 11988.87 },
          },
        },
      ],
    },
    "Vendas 2026",
  );
  docDocId = await createOfficeDoc(
    adminPage,
    `contrato-${run}.docx`,
    documentSnapshot(),
    "Contrato de prestação de serviços",
  );
  secretDocId = await createOfficeDoc(
    adminPage,
    `particular-${run}.xlsx`,
    workbook([["Secreto", 1, 2]]),
    "Particular",
  );

  // Sharing with a project needs a real one the admin owns (Sentinel, Gemini 94): the server
  // answers 404 for any other id, made-up ones included.
  const createdProject = await api(adminPage, "/api/projects", {
    method: "POST",
    body: { name: `Projeto E2E ${run}` },
  });
  expect(createdProject.status).toBe(201);
  e2eProjectId = createdProject.body.project.id;

  const projectShare = await api(
    adminPage,
    `/api/office/${sheetDocId}/shares`,
    {
      method: "POST",
      body: {
        scopeType: "project",
        scopeId: e2eProjectId,
        scopeLabel: "Projeto E2E",
        role: "edit",
      },
    },
  );
  expect(projectShare.status).toBe(201);

  const version = await api(adminPage, `/api/office/${sheetDocId}`, {
    method: "PATCH",
    body: {
      snapshot: workbook([
        ["Infra", 130, 140],
        ["Banco", 250, 280],
        ["Pessoas", 320, 330],
        ["Marketing", 90, 110],
        ["Jurídico", 60, 70],
        ["Produto", 210, 230],
      ]),
      expectedVersion: 1,
      summary: "1 célula mudou em Custos",
    },
  });
  expect(version.status).toBe(200);
}, 300_000);

afterAll(async () => {
  await adminContext?.close().catch(() => {});
  await browser?.close().catch(() => {});
});

test("captures the sheet and document boards in both sizes, themes and languages", async () => {
  await captureEditor(sheetDocId, "planilha-tela-cheia");
  await captureEditor(docDocId, "documento-tela-cheia");
}, 600_000);

test("captures the open-in, share, history and changes panels in both sizes and themes", async () => {
  for (const [width, height, suffix] of [
    [1440, 1000, "1440"],
    [390, 900, "390"],
  ] as Array<[number, number, string]>) {
    for (const theme of ["light", "dark"] as const) {
      const { context, page } = await openContext(
        { width, height },
        theme,
        "pt-BR",
      );
      const themeSuffix = theme === "light" ? "claro" : "escuro";
      try {
        await page.goto(`${BASE}/files/${sheetDocId}`, {
          waitUntil: "domcontentloaded",
        });
        await page.locator('[data-slot="office-editor-shell"]').waitFor();
        await page.getByRole("button", { name: "Mais ações" }).click();
        await page.getByRole("menuitem", { name: "Ver mudanças" }).click();
        await page.locator('[data-slot="office-banner-changes"]').waitFor();
        await shot(page, `ver-mudancas-${suffix}-${themeSuffix}-pt`);
        await page.getByRole("button", { name: "Mais ações" }).click();
        await page
          .getByRole("menuitem", { name: "Histórico de versões" })
          .click();
        await page
          .locator('[data-slot="office-version-history-popover"]')
          .waitFor();
        await shot(page, `historico-de-versoes-${suffix}-${themeSuffix}-pt`);
        await page.keyboard.press("Escape");
        await page.locator('[data-slot="office-share-button"]').click();
        await page.locator('[data-slot="office-share-modal"]').waitFor();
        await shot(page, `compartilhar-${suffix}-${themeSuffix}-pt`);
        await page.locator('[data-slot="office-share-done"]').click();
        await page.getByRole("button", { name: "Abrir em…" }).click();
        await page.locator('[data-slot="office-open-in-menu"]').waitFor();
        await shot(page, `menu-abrir-em-${suffix}-${themeSuffix}-pt`);
        await page.keyboard.press("Escape");
      } finally {
        await context.close();
      }
    }
  }
}, 600_000);

test("captures the read-only and tab-locked states", async () => {
  await captureState(
    docDocId,
    "caso-so-leitura",
    async () => {},
    '[data-slot="office-banner-readonly"]',
    { state: "read_only" },
  );
  await captureState(
    sheetDocId,
    "caso-aba-em-uso",
    async () => {},
    '[data-slot="office-banner-tab-locked"]',
    { state: "tab_locked" },
  );
}, 300_000);

test("captures the offline, conflict, large-sheet and staged states", async () => {
  await captureState(
    sheetDocId,
    "caso-sem-conexao",
    async (page) => {
      await page.locator('[data-slot="office-editor-shell"]').waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    },
    '[data-slot="office-banner-offline"]',
  );
  await captureState(
    sheetDocId,
    "caso-conflito-com-o-agente",
    async () => {},
    '[data-slot="office-banner-agent-conflict"]',
    { state: "conflict" },
  );
  await captureState(
    largeDocId,
    "caso-planilha-grande",
    async () => {},
    '[data-slot="office-banner-large-sheet"]',
  );
  await captureState(
    secretDocId,
    "caso-sem-acesso",
    async () => {},
    '[data-slot="office-editor-no-access"]',
    { state: "no_access" },
  );
  await captureState(
    sheetDocId,
    "caso-nao-abriu",
    async () => {},
    '[data-slot="office-editor-failed"]',
    { state: "failed" },
  );
}, 300_000);

test("captures the loading skeleton", async () => {
  for (const [width, height, suffix] of [
    [1440, 1000, "1440"],
    [390, 900, "390"],
  ] as Array<[number, number, string]>) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: "light",
      storageState: adminState,
    });
    await context.addInitScript(() => {
      localStorage.setItem("openbot.locale", "pt-BR");
      localStorage.setItem("openbot-theme", "light");
    });
    await context.route(`**/api/office/${sheetDocId}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 8000));
      await route.continue();
    });
    const page = await context.newPage();
    try {
      await page.goto(`${BASE}/files/${sheetDocId}`, {
        waitUntil: "domcontentloaded",
      });
      await page
        .locator('[data-slot="office-editor-loading"]')
        .waitFor({ timeout: 20_000 });
      await shot(page, `caso-carregando-${suffix}-claro-pt`);
    } finally {
      await context.close();
    }
  }
}, 180_000);

test("two browser contexts co-edit the same .docx document live via Tiptap + Yjs", async () => {
  const peerA = await openContext(
    { width: 1280, height: 900 },
    "light",
    "pt-BR",
  );
  const peerB = await openContext(
    { width: 1280, height: 900 },
    "light",
    "pt-BR",
  );
  try {
    await Promise.all([
      peerA.page.goto(`${BASE}/files/${docDocId}`, {
        waitUntil: "domcontentloaded",
      }),
      peerB.page.goto(`${BASE}/files/${docDocId}`, {
        waitUntil: "domcontentloaded",
      }),
    ]);

    const editorA = peerA.page
      .locator('[data-slot="office-doc-content"]')
      .first();
    const editorB = peerB.page
      .locator('[data-slot="office-doc-content"]')
      .first();
    await Promise.all([
      editorA.waitFor({ timeout: 60_000 }),
      editorB.waitFor({ timeout: 60_000 }),
    ]);

    const marker = `coedit-docx-${run}`;
    await editorA.click();
    await peerA.page.keyboard.press("End");
    await peerA.page.keyboard.type(` ${marker}`);

    const deadline = Date.now() + 20_000;
    let seen = "";
    while (Date.now() < deadline) {
      seen = (await editorB.textContent()) ?? "";
      if (seen.includes(marker)) break;
      await peerB.page.waitForTimeout(250);
    }
    expect(seen).toContain(marker);
  } finally {
    await peerA.context.close();
    await peerB.context.close();
  }
}, 180_000);

test("two browser contexts co-edit the same .xlsx spreadsheet live via Univer + Yjs", async () => {
  const peerA = await openContext(
    { width: 1280, height: 900 },
    "light",
    "pt-BR",
  );
  const peerB = await openContext(
    { width: 1280, height: 900 },
    "light",
    "pt-BR",
  );
  try {
    await Promise.all([
      peerA.page.goto(`${BASE}/files/${sheetDocId}`, {
        waitUntil: "domcontentloaded",
      }),
      peerB.page.goto(`${BASE}/files/${sheetDocId}`, {
        waitUntil: "domcontentloaded",
      }),
    ]);

    await Promise.all([
      peerA.page
        .locator('[data-slot="office-sheet-editor"] canvas >> visible=true')
        .first()
        .waitFor({ timeout: 60_000 }),
      peerB.page
        .locator('[data-slot="office-sheet-editor"] canvas >> visible=true')
        .first()
        .waitFor({ timeout: 60_000 }),
    ]);

    // Peer A edits A1 through the formula bar; peer B sees the value live.
    const marker = `Sync-${Date.now()}`;
    const inputA = peerA.page.locator(
      '[data-slot="office-sheet-formula-bar"] input',
    );
    const inputB = peerB.page.locator(
      '[data-slot="office-sheet-formula-bar"] input',
    );
    await inputA.fill(marker);
    await inputA.press("Enter");
    const deadline = Date.now() + 20_000;
    let seen = "";
    while (Date.now() < deadline) {
      seen = await inputB.inputValue();
      if (seen === marker) break;
      await peerB.page.waitForTimeout(250);
    }
    expect(seen).toBe(marker);

    // Both contexts render Univer's canvas and stay connected to the same Yjs room.
    const canvasCountA = await peerA.page
      .locator('[data-slot="office-sheet-editor"] canvas')
      .count();
    const canvasCountB = await peerB.page
      .locator('[data-slot="office-sheet-editor"] canvas')
      .count();
    expect(canvasCountA).toBeGreaterThan(0);
    expect(canvasCountB).toBeGreaterThan(0);
  } finally {
    await peerA.context.close();
    await peerB.context.close();
  }
}, 180_000);

test("floating version history popover shows changes for an older version, share modal and open-in menu work (#76)", async () => {
  // Create a 3rd version so we can inspect changes of an older version (v2) vs latest (v3).
  const v3 = await api(adminPage, `/api/office/${sheetDocId}`, {
    method: "PATCH",
    body: {
      snapshot: workbook([
        ["Infra", 130, 155],
        ["Banco", 250, 280],
        ["Pessoas", 320, 330],
        ["Marketing", 90, 110],
        ["Jurídico", 60, 70],
        ["Produto", 210, 230],
      ]),
      expectedVersion: 2,
      summary: "Atualizou Q2 de Infra",
    },
  });
  expect(v3.status).toBe(200);

  const { context, page } = await openContext(
    { width: 1440, height: 1000 },
    "light",
    "pt-BR",
  );
  try {
    await page.goto(`${BASE}/files/${sheetDocId}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .locator('[data-slot="office-sheet-editor"] canvas >> visible=true')
      .first()
      .waitFor({ timeout: 60_000 });

    // Open floating Version History popover
    await page.getByRole("button", { name: "Mais ações" }).click();
    await page.getByRole("menuitem", { name: "Histórico de versões" }).click();
    const popover = page.locator(
      '[data-slot="office-version-history-popover"]',
    );
    await popover.waitFor({ timeout: 20_000 });

    // Click "Ver mudanças" on an older version (v2) and verify banner reflects version 2
    const olderSeeChanges = popover
      .locator(
        '[data-slot="office-version-item"][data-version="2"] [data-slot="office-version-see-changes"]',
      )
      .first();
    await olderSeeChanges.click();
    const banner = page.locator('[data-slot="office-banner-changes"]');
    await banner.waitFor({ timeout: 20_000 });
    expect(await banner.getAttribute("data-version")).toBe("2");
    await shot(page, "historico-versao-antiga-1440-claro-pt");

    // Close popover, open Share modal and verify Owner badge + search input
    await page.keyboard.press("Escape");
    await page.locator('[data-slot="office-share-button"]').click();
    const shareModal = page.locator('[data-slot="office-share-modal"]');
    await shareModal.waitFor({ timeout: 20_000 });
    expect(await shareModal.textContent()).toContain("Dono");
    await shot(page, "compartilhar-modal-1440-claro-pt");
    await shareModal.getByRole("button", { name: "Concluído" }).click();

    // Open "Abrir em…" menu and verify PDF, CSV tab, and Upload new version items
    await page.getByRole("button", { name: "Abrir em…" }).click();
    const menu = page.locator('[data-slot="office-open-in-menu"]');
    await menu.waitFor({ timeout: 20_000 });
    const menuText = (await menu.textContent()) ?? "";
    expect(menuText).toContain("Baixar como PDF");
    expect(menuText).toContain("Baixar esta aba como .csv");
    expect(menuText).toContain("Enviar versão nova…");
    await shot(page, "menu-abrir-em-completo-1440-claro-pt");
  } finally {
    await context.close();
  }
}, 180_000);

test("share role change, CSV tab download and PDF export work in the mounted app (#76)", async () => {
  const projectId = e2eProjectId;
  const added = await api(adminPage, `/api/office/${sheetDocId}/shares`, {
    method: "POST",
    body: {
      scopeType: "project",
      scopeId: projectId,
      scopeLabel: "Projeto E2E",
      role: "edit",
    },
  });
  expect(added.status).toBe(201);

  const { context, page } = await openContext(
    { width: 1440, height: 1000 },
    "light",
    "pt-BR",
  );
  try {
    await page.goto(`${BASE}/files/${sheetDocId}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .locator('[data-slot="office-sheet-editor"] canvas >> visible=true')
      .first()
      .waitFor({ timeout: 60_000 });

    // Share modal: change the project role from edit to comment through the menu.
    await page.getByRole("button", { name: "Compartilhar" }).click();
    const modal = page.locator('[data-slot="office-share-modal"]');
    await modal.waitFor({ timeout: 20_000 });
    const row = modal
      .locator('[data-slot="office-share-row"]')
      .filter({ hasText: "Projeto E2E" });
    await row.waitFor({ timeout: 20_000 });
    await row.locator('[data-slot="office-share-role-trigger"]').click();
    await page.getByRole("menuitem", { name: "Pode comentar" }).click();
    const roleDeadline = Date.now() + 20_000;
    let rowText = "";
    while (Date.now() < roleDeadline) {
      rowText = (await row.textContent()) ?? "";
      if (rowText.includes("Pode comentar")) break;
      await page.waitForTimeout(250);
    }
    expect(rowText).toContain("Pode comentar");
    await shot(page, "compartilhar-papel-alterado-1440-claro-pt");

    const shares = await api(adminPage, `/api/office/${sheetDocId}/shares`);
    const changed = (
      shares.body.shares as Array<{ scopeId: string; role: string }>
    ).find((share) => share.scopeId === projectId);
    expect(changed?.role).toBe("comment");
    await modal.getByRole("button", { name: "Concluído" }).click();

    // CSV of the current tab, generated from the snapshot.
    await openInMenu(page);
    const [csvDownload] = await Promise.all([
      page.waitForEvent("download", { timeout: 60_000 }),
      page.getByRole("menuitem", { name: "Baixar esta aba como .csv" }).click(),
    ]);
    const csvPath = join(SHOTS, "planilha-aba-exportada.csv");
    await csvDownload.saveAs(csvPath);
    const csvText = await Bun.file(csvPath).text();
    expect(csvText).toContain("Categoria");
    expect(csvText).toContain("Infra");
    await waitForMenuClosed(page);

    // PDF of the spreadsheet (gridcraft-cli → html → wordcraft-cli).
    await openInMenu(page);
    const [sheetPdf] = await Promise.all([
      page.waitForEvent("download", { timeout: 240_000 }),
      page.getByRole("menuitem", { name: "Baixar como PDF" }).click(),
    ]);
    const sheetPdfPath = join(SHOTS, "planilha-exportada.pdf");
    await sheetPdf.saveAs(sheetPdfPath);
    const sheetPdfHead = new TextDecoder().decode(
      new Uint8Array(await Bun.file(sheetPdfPath).arrayBuffer()).slice(0, 5),
    );
    expect(sheetPdfHead).toBe("%PDF-");

    // PDF of the document (docx → wordcraft-cli).
    await page.goto(`${BASE}/files/${docDocId}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .locator('[data-slot="office-doc-content"]')
      .first()
      .waitFor({ timeout: 60_000 });
    await openInMenu(page);
    const [docPdf] = await Promise.all([
      page.waitForEvent("download", { timeout: 240_000 }),
      page.getByRole("menuitem", { name: "Baixar como PDF" }).click(),
    ]);
    const docPdfPath = join(SHOTS, "documento-exportado.pdf");
    await docPdf.saveAs(docPdfPath);
    const docPdfHead = new TextDecoder().decode(
      new Uint8Array(await Bun.file(docPdfPath).arrayBuffer()).slice(0, 5),
    );
    expect(docPdfHead).toBe("%PDF-");
  } finally {
    await context.close();
  }
}, 420_000);

test("server evaluates imported .xlsx formulas (SUM, AVERAGE and cross-sheet) (#76)", async () => {
  const formulaDocId = await createOfficeDoc(
    adminPage,
    `formulas-${run}.xlsx`,
    workbook([["Base", 10, 20]]),
    "Fórmulas no servidor",
  );

  const wb = new ExcelJS.Workbook();
  const dados = wb.addWorksheet("Dados");
  dados.getCell("A1").value = 10;
  dados.getCell("A2").value = 20;
  dados.getCell("A3").value = 30;
  dados.getCell("A4").value = 40;
  dados.getCell("A5").value = { formula: "SUM(A1:A4)" };
  dados.getCell("A6").value = { formula: "AVERAGE(A1:A4)" };
  const resumo = wb.addWorksheet("Resumo");
  resumo.getCell("B1").value = { formula: "Dados!A5*2" };
  const buffer = await wb.xlsx.writeBuffer();

  const uploaded = await api(
    adminPage,
    `/api/office/${formulaDocId}/upload-version`,
    {
      method: "POST",
      body: {
        fileName: `formulas-${run}.xlsx`,
        contentBase64: Buffer.from(buffer as ArrayBuffer).toString("base64"),
        summary: "Fórmulas calculadas no servidor",
      },
    },
  );
  expect(uploaded.status).toBe(201);

  const read = await api(adminPage, `/api/office/${formulaDocId}`);
  const snapshot = read.body.document.snapshot as {
    sheets: Array<{
      name: string;
      cells: Record<string, { value: unknown; formula?: string }>;
    }>;
  };
  const dadosSheet = snapshot.sheets.find((sheet) => sheet.name === "Dados");
  const resumoSheet = snapshot.sheets.find((sheet) => sheet.name === "Resumo");
  expect(dadosSheet?.cells.A5?.value).toBe(100);
  expect(dadosSheet?.cells.A6?.value).toBe(25);
  expect(resumoSheet?.cells.B1?.value).toBe(200);
  expect(dadosSheet?.cells.A5?.formula).toBe("=SUM(A1:A4)");
});
