/**
 * #789: a project's boards as Figma "Quadros" draws them, over a real server and database: the
 * list, an open board, a new flow with its trigger menu, the board's history, and a phone.
 */
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS = resolve(process.env.CAPTURES_DIR ?? "/tmp/quadros-789");
mkdirSync(SHOTS, { recursive: true });

async function send(page: Page, path: string, data: unknown) {
  const response = await page.request.post(`${BASE}${path}`, { data });
  if (!response.ok())
    throw new Error(`${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}

const card = (
  id: string,
  text: string,
  x: number,
  y: number,
  color: string,
  author: string,
) => ({
  id,
  kind: "note",
  x,
  y,
  w: 200,
  h: 120,
  data: { text, color, author },
});
const title = (id: string, text: string, x: number) => ({
  id,
  kind: "text",
  x,
  y: 36,
  w: 200,
  h: 24,
  data: { text },
});

/** The board the frame draws ("Mapa da beta 21"). */
const MAP = [
  {
    id: "grupo",
    kind: "group",
    x: 476,
    y: 64,
    w: 228,
    h: 420,
    data: {
      label: "Atlas · antes da beta",
      childIds: ["n4", "n5", "n6"],
    },
  },
  title("t1", "Entrou", 218),
  title("t2", "Falta", 490),
  title("t3", "Depois da beta", 762),
  card("n1", "Cartão de Acesso total (#744)", 218, 76, "mint", "Atlas"),
  card("n2", "Ocultar coluna nas Tarefas (#788)", 218, 208, "mint", "Atlas"),
  card("n3", "Páginas no código (#774)", 218, 340, "mint", "Gemini · Vértice"),
  card("n4", "Projeto na caixa de mensagem (#746)", 490, 76, "amber", "Atlas"),
  card("n5", "Janela de contexto (#760)", 490, 208, "amber", "Atlas"),
  card(
    "n6",
    "Conferir #716, #711 e #489 no app montado",
    490,
    340,
    "rose",
    "Atlas",
  ),
  card("n7", "Quadro colaborativo (#789)", 762, 76, "sky", "Nexus"),
  card("n8", "Automações: quando X, faça Y (#684)", 762, 208, "sky", "Gemini"),
  card("n9", "Plano Gemini (#77)", 762, 340, "sky", "Nexus"),
  {
    id: "s1",
    kind: "shape",
    x: 440,
    y: 540,
    w: 300,
    h: 60,
    data: { text: "Montar a beta 21", shape: "rectangle", color: "slate" },
  },
];

test("boards: list, open board, request, comments, flow, phone", async () => {
  const browser = await chromium.launch();
  try {
    const setup = await browser.newContext({ baseURL: BASE, locale: "pt-BR" });
    const admin = await setup.newPage();
    await signIn(admin, e2eConfig.adminEmail, e2eConfig.adminPassword);
    await send(admin, "/api/me/onboarding", { completed: true });
    const { project } = await send(admin, "/api/projects", {
      name: "Site novo",
      description: "Casca nova, Figma e a beta 21.",
    });
    const { agent } = await send(admin, "/api/agents", {
      name: "Vega",
      title: "Design",
      roleDescription: "Cuida do quadro.",
    });
    await send(admin, `/api/projects/${project.id}/agents`, {
      agentId: agent.id,
    });
    const board = async (
      name: string,
      nodes: unknown[],
      edges: unknown[] = [],
    ) =>
      (
        await send(admin, "/api/boards", {
          projectId: project.id,
          title: name,
          document: { schemaVersion: 1, nodes, edges },
        })
      ).board.id as string;
    const free = await board("Mapa da beta 21", MAP, [
      { id: "e1", from: "n6", to: "s1" },
    ]);
    const work = await board("Rascunho", [
      card("a", "Primeira", 100, 100, "amber", "Vega"),
      card("b", "Segunda", 420, 100, "sky", "Vega"),
    ]);
    const flow = await board("Novo fluxo", [
      { id: "g1", kind: "trigger", x: 170, y: 250, w: 320, h: 141, data: {} },
    ]);
    const built = await board(
      "Beta 21 em dia",
      [
        {
          id: "g1",
          kind: "trigger",
          x: 110,
          y: 202,
          w: 320,
          h: 308,
          data: {
            triggerType: "task.status_changed",
            enabled: true,
            filters: [{ field: "toStatus", op: "eq", value: "done" }],
          },
        },
        {
          id: "x1",
          kind: "action",
          x: 560,
          y: 60,
          w: 320,
          h: 222,
          data: { actionKind: "refresh_page_blocks", actionConfig: {} },
        },
        {
          id: "v1",
          kind: "agent",
          x: 560,
          y: 314,
          w: 340,
          h: 380,
          data: {
            ref: agent.id,
            text: "Quando uma tarefa da beta 21 for concluída, escreva no canal #beta, em 2 linhas, o que entrou e o que ainda falta.",
          },
        },
      ],
      [
        { id: "e1", from: "g1", to: "x1" },
        { id: "e2", from: "g1", to: "v1" },
      ],
    );
    // A real comment on a note, answered by a person in the same conversation.
    const { comment } = await send(admin, `/api/boards/${free}/comments`, {
      nodeId: "n7",
      text: "Isso entra na 21 ou fica para a 22?",
    });
    const state = await setup.storageState();

    /* ---- What really works, over the real server: write, connect, undo, delete, ask. ---- */
    {
      const context = await browser.newContext({
        baseURL: BASE,
        storageState: state,
        viewport: { width: 1440, height: 900 },
        locale: "pt-BR",
      });
      await context.addInitScript(() =>
        localStorage.setItem("openbot.locale", "pt-BR"),
      );
      const page = await context.newPage();
      const saved = async () =>
        (await (await page.request.get(`${BASE}/api/boards/${work}`)).json())
          .board.document as {
          nodes: { id: string; data: { text?: string; author?: string } }[];
          edges: { from: string; to: string }[];
        };
      const until = async (
        ok: (doc: Awaited<ReturnType<typeof saved>>) => boolean,
        what: string,
      ) => {
        for (let i = 0; i < 40; i += 1) {
          if (ok(await saved())) return;
          await page.waitForTimeout(250);
        }
        throw new Error(`${what}: ${JSON.stringify(await saved())}`);
      };
      await page.goto(`${BASE}/projects/${project.id}/boards/${work}`);
      await page.getByText("Segunda").waitFor();
      await page.waitForTimeout(600);
      await page.keyboard.press("n");
      await page.keyboard.type("Nota escrita agora");
      await until(
        (doc) =>
          doc.nodes.some(
            (node) =>
              node.data.text === "Nota escrita agora" &&
              Boolean(node.data.author),
          ),
        "the note is kept, signed",
      );
      await page
        .locator(".react-flow__pane")
        .click({ position: { x: 30, y: 30 } });
      await page.keyboard.press("l");
      await page.locator('[data-id="a"]').click();
      await page.locator('[data-id="b"]').click();
      await until(
        (doc) => doc.edges.some((edge) => edge.from === "a" && edge.to === "b"),
        "the connection is kept",
      );
      await page.keyboard.press("Escape");
      await page.keyboard.press("Meta+z");
      await until((doc) => doc.edges.length === 0, "undo");
      await page.locator('[data-id="b"]').click();
      await page.keyboard.press("Delete");
      await until(
        (doc) => !doc.nodes.some((node) => node.id === "b"),
        "the note is gone",
      );
      // This installation has no AI account: the run starts, fails, and says so on the same card.
      await page.getByRole("button", { name: "Pedir ao agente" }).click();
      await page
        .getByRole("textbox", { name: "O que o agente deve fazer no quadro?" })
        .fill("Organize as notas.");
      await page.keyboard.press("Enter");
      await page.locator('[data-slot="board-run"]').waitFor();
      await page
        .locator('[data-slot="board-run"]:not([data-status="running"])')
        .waitFor({ timeout: 60_000 });
      await context.close();
    }

    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const)
      for (const theme of ["light", "dark"] as const)
        for (const language of ["pt-BR", "en"] as const) {
          const phone = width === 390;
          const context = await browser.newContext({
            baseURL: BASE,
            storageState: state,
            viewport: { width, height },
            colorScheme: theme,
            locale: language,
            hasTouch: phone,
          });
          await context.addInitScript(
            ([lang, mode]) => {
              localStorage.setItem("openbot.locale", lang);
              localStorage.setItem("openbot-theme", mode);
            },
            [language, theme] as const,
          );
          const page = await context.newPage();
          const pt = language === "pt-BR";
          const shot = async (name: string) => {
            await page.waitForTimeout(700);
            await page.screenshot({
              path: join(
                SHOTS,
                `${name}-${width}-${theme === "light" ? "claro" : "escuro"}-${language.slice(0, 2)}.png`,
              ),
            });
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth - window.innerWidth,
              ),
            ).toBeLessThanOrEqual(0);
          };
          const ask = page.getByRole("button", {
            name: pt ? "Pedir ao agente" : "Ask the agent",
          });

          // The agent's answers are played back here: this installation has no AI account.
          await page.route(`**/api/boards/${free}/ask`, (route) =>
            route.fulfill({
              status: 202,
              json: {
                prompt: "",
                run: {
                  runId: "r1",
                  boardId: free,
                  agentId: agent.id,
                  status: "running",
                  preRunVersion: 1,
                  startedAt: new Date().toISOString(),
                  finishedAt: null,
                  steps: [
                    {
                      id: "1",
                      status: "done",
                      label: 'Separei as 3 notas de "Falta"',
                    },
                    {
                      id: "2",
                      status: "in_progress",
                      label: 'Criando o grupo "Atlas · antes da beta"',
                    },
                    {
                      id: "3",
                      status: "pending",
                      label: 'Ligar o grupo em "Montar a beta 21"',
                    },
                    { id: "4", status: "pending", label: "Conferir o quadro" },
                  ],
                },
              },
            }),
          );
          await page.route(`**/api/boards/${free}`, async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            const response = await route.fetch();
            const json = await response.json();
            json.board.comments.push({
              ...comment,
              id: "resposta",
              authorKind: "agent",
              parentId: comment.id,
              createdAt: new Date().toISOString(),
              text: 'Fica para a 22, por isso está em "Depois da beta". Avisei o Nexus.',
            });
            json.board.comments[0].text =
              "@Vega isso entra na 21 ou fica para a 22?";
            return route.fulfill({ response, json });
          });
          await page.route(`**/api/boards/${built}/flow`, (route) =>
            route.fulfill({
              json: {
                flow: {
                  automationId: "auto",
                  enabled: true,
                  runsToday: 3,
                  runsWithAiToday: 1,
                  maxAgentRunsPerDay: 10,
                  lastRun: {
                    at: new Date(Date.now() - 120_000).toISOString(),
                    status: "success",
                    summary:
                      "Entrou o #744 (Acesso total). Faltam #746, #760 e a revisão do #716.",
                    tokensUsed: 0,
                  },
                },
              },
            }),
          );

          await page.goto(`${BASE}/projects/${project.id}?tab=boards`);
          await page.getByText("Mapa da beta 21").first().waitFor();
          await shot("01-lista");

          await page.goto(`${BASE}/projects/${project.id}/boards/${free}`);
          await page.getByText("Plano Gemini (#77)").first().waitFor();
          await shot("05-quadro");

          if (phone) {
            await page.locator('[data-id="n1"]').tap();
            await page.locator('[data-slot="board-thread"]').waitFor();
            await shot("07-comentar");
            await page.keyboard.press("Escape");
          } else {
            await page
              .getByRole("button", {
                name: pt
                  ? "2 comentários nesta nota"
                  : "2 comments on this note",
              })
              .click();
            await page.locator('[data-slot="board-thread"]').waitFor();
            await shot("07-conversa");
            await page.locator('[data-slot="board-thread"] input').fill("@ve");
            await page.getByRole("option", { name: "Vega" }).waitFor();
            await shot("07b-chamar");
            await page.keyboard.press("Escape");
          }
          await page
            .locator('[data-slot="board-thread"]')
            .waitFor({ state: "hidden" });

          await ask.click();
          await page.getByRole("textbox").last().waitFor();
          await shot("06a-pedir");
          await page
            .getByRole("textbox", {
              name: pt
                ? "O que o agente deve fazer no quadro?"
                : "What should the agent do on the board?",
            })
            .fill(
              'Agrupa o que falta por dono e liga tudo no "Montar a beta 21".',
            );
          await page
            .getByRole("button", {
              name: pt ? "Enviar pedido" : "Send request",
            })
            .click();
          await page.locator('[data-slot="board-run"]').waitFor();
          await shot("06-andamento");

          if (!phone) {
            await page
              .getByRole("button", {
                name: pt ? "Usar a janela toda" : "Use the whole window",
              })
              .click();
            await shot("08-expandido");
            await page
              .getByRole("button", {
                name: pt ? "Mostrar a barra lateral" : "Show the sidebar",
              })
              .click();
          }

          await page.goto(`${BASE}/projects/${project.id}/boards/${built}`);
          await page
            .getByText(pt ? "Gatilho" : "Trigger", { exact: true })
            .waitFor();
          await shot("10-fluxo");
          if (phone) {
            await context.close();
            continue;
          }
          await page.getByTestId("flow-next-step").last().click();
          await page.getByText(pt ? "Com IA" : "With AI").waitFor();
          await shot("11-proxima-etapa");
          await page.keyboard.press("Escape");

          await page.goto(`${BASE}/projects/${project.id}/boards/${flow}`);
          const add = page.getByRole("button", {
            name: pt ? /Adicionar gatilho/ : /Add trigger/,
          });
          await add.first().waitFor();
          await page.waitForTimeout(700);
          await add.first().click();
          const menu = page.locator('[data-slot="trigger-menu"]');
          await menu.waitFor();
          await shot("09-gatilho");
          await menu.getByText(pt ? "Mais gatilhos" : "More triggers").click();
          await menu.getByRole("textbox").fill(pt ? "aprovacao" : "approval");
          await menu.getByRole("button").first().waitFor();
          expect(await menu.getByRole("button").count()).toBe(1);
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
          await context.close();
        }
  } finally {
    await browser.close();
  }
}, 600_000);
