/**
 * #774, #786: a Live Page as Figma "Páginas" 01 to 07 draws it, over a real server and database:
 * the project's list, the page on its own screen, its history, and a draft beside a conversation.
 * Only the agent's proposal is served by the test, since the disposable install has no model.
 */
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS = resolve(process.env.CAPTURES_DIR ?? "/tmp/paginas-774");
mkdirSync(SHOTS, { recursive: true });

const table = (rows: string[][]) => ({
  id: "tarefas",
  component: "Table",
  props: { columns: ["Tarefa", "Quem", "Situação"], rows },
});
const ROWS = [
  ["Projeto na caixa de mensagem (#746)", "Atlas", "Em andamento"],
  ["Janela de contexto (#760)", "Atlas", "A fazer"],
  ["Conferir #716, #711 e #489", "Atlas", "A fazer"],
];
const blocks = (rows: string[][]) => [
  {
    id: "resumo",
    component: "Text",
    props: {
      text: "O que entrou, o que falta e quem cuida. Atualizado com as tarefas do projeto Site novo.",
    },
  },
  { id: "k1", component: "KpiCard", props: { label: "Entraram", value: 6 } },
  { id: "k2", component: "KpiCard", props: { label: "Faltam", value: 3 } },
  { id: "k3", component: "KpiCard", props: { label: "Bloqueios", value: 0 } },
  {
    id: "dias",
    component: "Chart",
    props: {
      chartType: "bar",
      title: "Entregas por dia",
      xKey: "dia",
      series: [{ key: "entregas", label: "Entregas" }],
      data: [
        { dia: "qui", entregas: 2 },
        { dia: "sex", entregas: 4 },
        { dia: "sáb", entregas: 1 },
        { dia: "seg", entregas: 6 },
        { dia: "ter", entregas: 4 },
      ],
    },
  },
  table(rows),
];

async function send(page: Page, path: string, data: unknown) {
  const response = await page.request.post(`${BASE}${path}`, { data });
  if (!response.ok())
    throw new Error(`${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test("a Live Page: list, screen, mark and ask, history, draft", async () => {
  const browser: Browser = await chromium.launch();
  try {
    const setup = await browser.newContext({ baseURL: BASE, locale: "pt-BR" });
    const admin = await setup.newPage();
    await signIn(admin, e2eConfig.adminEmail, e2eConfig.adminPassword);
    await send(admin, "/api/me/onboarding", { completed: true });
    const { agent } = await send(admin, "/api/agents", {
      name: "Vega",
      title: "Dados",
      roleDescription: "Monta painéis.",
      visibility: "private",
    });
    const { project } = await send(admin, "/api/projects", {
      name: "Site novo",
      description: "Casca nova, Figma e a beta 21.",
      agentIds: [agent.id],
    });
    await admin.request.post(`${BASE}/api/projects/${project.id}/agents`, {
      data: { agentId: agent.id },
    });
    const { channel } = await send(admin, "/api/channels", {
      agentIds: [agent.id],
    });
    const make = async (ownerScope: string, title: string) =>
      (
        await send(admin, "/api/pages", {
          ownerScope,
          projectId: ownerScope === "project" ? project.id : undefined,
          title,
          document: { schemaVersion: 1, blocks: blocks(ROWS) },
          ownerAgentId: agent.id,
        })
      ).page.id as string;
    await make("project", "Orçamento de dezembro");
    const second = await make("project", "Mapa das telas do Figma");
    const pageId = await make("project", "Painel da beta 21");
    await send(admin, `/api/pages/${second}/schedule`, {
      cron: "0 8 * * 1",
      timezone: "America/Sao_Paulo",
    });
    // Real versions: going back to the first one is itself a version.
    for (let i = 0; i < 5; i += 1)
      await send(admin, `/api/pages/${pageId}/restore`, { version: 1 });
    const draftId = await make("draft", "Painel da beta 21");
    const state = await setup.storageState();

    const merged = table([
      ROWS[0],
      ["Contexto e conferência das issues", "Atlas", "A fazer"],
    ]);
    const proposal = {
      editId: "e1",
      blockId: "tarefas",
      baseVersion: 6,
      before: table(ROWS),
      after: merged,
      summary: "",
      expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
    };
    for (const [width, height] of [
      [1440, 900],
      [1920, 1080],
      [390, 844],
    ] as const)
      for (const theme of ["light", "dark"] as const)
        for (const language of ["pt-BR", "en"] as const) {
          if (width === 1920 && (theme === "dark" || language === "en"))
            continue;
          const context = await browser.newContext({
            baseURL: BASE,
            storageState: state,
            viewport: { width, height },
            colorScheme: theme,
            locale: language,
          });
          await context.addInitScript(
            ([lang, mode]) => {
              localStorage.setItem("openbot.locale", lang);
              localStorage.setItem("openbot-theme", mode);
            },
            [language, theme] as const,
          );
          const page = await context.newPage();
          await page.route("**/api/pages/*/edits", (route) =>
            route.fulfill({ json: proposal }),
          );
          await page.route("**/api/pages/*/edits/*/discard", (route) =>
            route.fulfill({ json: { discarded: true } }),
          );
          const shot = async (name: string) => {
            await page.waitForTimeout(450);
            await page.screenshot({
              path: join(
                SHOTS,
                `${name}-${width}-${theme === "light" ? "claro" : "escuro"}-${language.slice(0, 2)}.png`,
              ),
            });
            await noOverflow(page);
          };
          const pt = language === "pt-BR";

          await page.goto(`${BASE}/projects/${project.id}?tab=pages`);
          const row = page.getByRole("button", { name: /Painel da beta 21/ });
          await row.waitFor();
          // The list says which page refreshes itself, from the real routine.
          await page
            .getByText(
              pt
                ? "v1 · atualiza toda segunda às 08:00"
                : "v1 · updates Mondays at 08:00",
            )
            .waitFor();
          await shot("01-lista");
          await row.click();
          await page.waitForURL(`**/projects/${project.id}/pages/${pageId}`);
          await page
            .locator('[data-page-block-id="dias"] li')
            .first()
            .waitFor();
          await page.waitForTimeout(900);
          await shot("07-pagina");

          const rows = page.locator('[data-page-block-id="tarefas"] tbody tr');
          await rows.nth(2).scrollIntoViewIfNeeded();
          await rows.nth(1).hover();
          await page.mouse.down();
          await rows.nth(2).hover();
          await page.mouse.up();
          await page
            .getByText(pt ? "2 linhas da tabela" : "2 rows of the table")
            .waitFor();
          await shot("04-marcar");
          const change = page.getByPlaceholder(
            pt ? "O que deve mudar?" : "What should change?",
          );
          await change.fill("Junta essas duas linhas em uma só");
          await change.press("Enter");
          await page
            .getByText(pt ? "Vega juntou 2 linhas" : "Vega merged 2 rows")
            .waitFor();
          await shot("05-previa");
          await page
            .getByRole("button", { name: pt ? "Descartar" : "Discard" })
            .click();

          if (width === 390) {
            await page
              .getByRole("button", {
                name: pt ? "Mais opções" : "More options",
              })
              .last()
              .click();
            await shot("07-menu");
            await page
              .getByRole("menuitem", {
                name: pt ? "Histórico de versões" : "Version history",
              })
              .click();
          } else
            await page
              .getByRole("button", { name: pt ? "Histórico" : "History" })
              .click();
          await page
            .getByText(
              pt ? "Mostrar versões anteriores" : "Show earlier versions",
            )
            .waitFor();
          await shot("07-historico");

          await page.goto(
            `${BASE}/channel/${channel.id}?canvas=true&page=${draftId}`,
          );
          await page
            .locator('[data-page-block-id="dias"] li')
            .first()
            .waitFor();
          await page.waitForTimeout(900);
          await shot("03-rascunho");
          await page
            .getByRole("button", {
              name: pt ? "Salvar no projeto" : "Save to project",
            })
            .first()
            .click();
          await page.getByRole("dialog").last().waitFor();
          await page.waitForTimeout(500);
          await shot("06-salvar");
          await context.close();
        }
  } finally {
    await browser.close();
  }
}, 420_000);
