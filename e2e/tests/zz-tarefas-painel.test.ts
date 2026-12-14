/** Capturas do painel da tarefa contra o Figma Tarefas 4, 5, 7, 11, 13 (#703). Atlas, 12/12. NÃO VAI PARA O GIT. */
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const SHOTS = process.env.CAPTURES_DIR!;
mkdirSync(SHOTS, { recursive: true });
const B = e2eConfig.baseURL;
async function shot(page: Page, file: string, act: () => Promise<unknown>) {
  try {
    await act();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, file) });
  } catch (e) {
    console.log("SKIP", file, String(e).slice(0, 400));
    await page.screenshot({ path: join(SHOTS, `ERR-${file}`) }).catch(() => {});
  }
}
const ago = (d: number, h: number, m: number) => {
  const x = new Date();
  x.setDate(x.getDate() - d);
  x.setHours(h, m, 0, 0);
  return x.toISOString();
};

test("painel da tarefa", async () => {
  const browser = await chromium.launch();
  const login = await browser.newContext({ baseURL: B });
  const lp = await login.newPage();
  await signIn(lp, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await lp.request.post(`${B}/api/me/onboarding`, {
    data: { completed: true },
  });
  const mk = async (name: string, title: string) =>
    (
      (await (
        await lp.request.post(`${B}/api/agents`, {
          data: { name, title, roleDescription: title, visibility: "private" },
        })
      ).json()) as { agent: { id: string } }
    ).agent.id;
  const lyra = await mk("Lyra", "Marketing");
  const pixel = await mk("Pixel", "Frontend");
  const pr = await lp.request.post(`${B}/api/projects`, {
    data: { name: "Site novo" },
  });
  const prj = (await pr.json()) as { project?: { id: string }; id?: string };
  const projectId = prj.project?.id ?? prj.id ?? null;
  console.log("PROJ", pr.status(), projectId);
  const add = async (
    title: string,
    status: string,
    agent: string | null,
    extra: object = {},
  ) => {
    const r = await lp.request.post(`${B}/api/board/items`, {
      data: {
        title,
        status,
        projectId: null,
        assignee: agent ? { kind: "agent", id: agent } : null,
      },
    });
    const j = (await r.json()) as {
      item?: { id: string };
      card?: { id: string };
      id?: string;
    };
    const id = j.item?.id ?? j.card?.id ?? j.id!;
    const p = await lp.request.patch(`${B}/api/board/items/${id}`, {
      data: extra,
    });
    if (!p.ok() || !r.ok())
      console.log("ADD", r.status(), p.status(), await p.text());
    return id;
  };
  await add("Pesquisar concorrentes de agenda online", "backlog", lyra, {
    labels: ["Pesquisa"],
  });
  const start = await add(
    "Revisar os textos da página de preços",
    "todo",
    lyra,
    { priority: "alta", dueOn: "2026-12-16", projectId },
  );
  const work = await add(
    "Revisar a casca do Calendário com o design system",
    "in_progress",
    pixel,
    {
      priority: "alta",
      labels: ["Design"],
      projectId,
      bodyMd:
        "Trocar as cores e medidas soltas da casca do Calendário pelos tokens do design system, igual às outras abas. Conferir em 1440 e 390, claro e escuro.",
    },
  );
  const review = await add(
    "Proposta para a Clínica Bem-Estar",
    "in_review",
    lyra,
    { priority: "urgente" },
  );
  await add("Publicar a beta 17", "done", pixel);
  const state = await login.storageState();
  await login.close();

  // O modelo falso não trabalha uma tarefa inteira: a situação, a história e o plano são servidos aqui.
  const L = { kind: "agent", id: lyra, name: "Lyra" };
  const P = { kind: "agent", id: pixel, name: "Pixel" };
  const G = { kind: "person", id: "g", name: "Ana" };
  const file = {
    id: "f1",
    name: "Proposta Clínica Bem-Estar.pdf",
    mimeType: "application/pdf",
    kind: "pdf",
    sizeBytes: 240_000,
    downloadUrl: "",
    previewUrl: "",
  };
  const ev = (
    id: string,
    kind: string,
    actor: object,
    createdAt: string,
    more: object = {},
  ) => ({
    id,
    itemId: "x",
    kind,
    actor,
    bodyMd: null,
    fromStatus: null,
    toStatus: null,
    attachments: [],
    createdAt,
    ...more,
  });
  const story: Record<string, unknown[]> = {
    [review]: [
      ev("1", "created", G, ago(1, 14, 2)),
      ev("2", "agent_started", L, ago(1, 14, 5), { toStatus: "in_progress" }),
      ev("3", "agent_comment", L, ago(0, 0, 10), {
        bodyMd:
          "Montei a proposta com os 3 planos e o desconto anual. Usei os preços da planilha.",
        attachments: [file],
      }),
      ev("4", "moved_to_review", L, ago(0, 0, 12), { toStatus: "in_review" }),
    ],
    [work]: [
      ev("1", "created", G, ago(1, 14, 2)),
      ev("2", "agent_started", P, ago(1, 14, 5), { toStatus: "in_progress" }),
      ev("3", "changes_requested", G, ago(0, 0, 5), {
        bodyMd: "Confere também no celular, por favor.",
      }),
    ],
  };
  const route = async (page: Page) => {
    await page.route("**/api/board/cards*", async (r) => {
      const a = await r.fetch();
      const j = (await a.json()) as {
        cards: {
          id: string;
          taskId: string | null;
          taskStatus: string | null;
        }[];
      };
      for (const c of j.cards) {
        if (c.id === work)
          Object.assign(c, { taskId: "t-w", taskStatus: "working" });
        if (c.id === review)
          Object.assign(c, {
            taskId: "t-r",
            taskStatus: "ready_for_review",
            commentCount: 4,
          });
      }
      await r.fulfill({ response: a, json: j });
    });
    await page.route("**/api/board/items/*/activity*", (r) => {
      const id = r.request().url().split("/items/")[1]!.split("/")[0]!;
      return r.fulfill({
        json: {
          events: story[id] ?? [ev("1", "created", G, ago(1, 14, 2))],
          nextCursor: null,
          hasMore: false,
          canAskAgent: id in story,
        },
      });
    });
    await page.route("**/api/board/items/*/subtasks", (r) =>
      r.fulfill({
        json: {
          taskId: "t-w",
          counts: {},
          subtasks: r.request().url().includes(work)
            ? [
                {
                  id: "1",
                  content: "Ler a casca nova e os tokens",
                  status: "completed",
                },
                {
                  id: "2",
                  content: "Trocar cores soltas pelos tokens",
                  status: "completed",
                },
                {
                  id: "3",
                  content: "Conferir 1440 e 390, claro e escuro",
                  status: "in_progress",
                },
                {
                  id: "4",
                  content: "Mandar capturas para revisão",
                  status: "pending",
                },
              ]
            : [],
        },
      }),
    );
    await page.route("**/api/board/items/*/deliveries", (r) =>
      r.fulfill({
        json: {
          taskId: "t",
          channelId: "ch-x",
          truncated: false,
          deliveries: [
            {
              ...file,
              deliveredAt: ago(0, 0, 10),
              agentId: lyra,
              agentName: "Lyra",
            },
          ],
        },
      }),
    );
  };
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
    [390, 844],
  ] as const)
    for (const theme of ["light", "dark"] as const)
      for (const lang of ["pt-BR", "en"] as const) {
        if (w === 1920 && (theme === "dark" || lang === "en")) continue;
        const ctx = await browser.newContext({
          baseURL: B,
          storageState: state,
          viewport: { width: w, height: h },
          colorScheme: theme,
        });
        await ctx.addInitScript(
          ([l, th]) => {
            localStorage.setItem("openbot.locale", l!);
            localStorage.setItem("openbot-theme", th!);
          },
          [lang, theme],
        );
        const page = await ctx.newPage();
        page.setDefaultTimeout(15000);
        await route(page);
        const n = `${w}-${theme === "light" ? "claro" : "escuro"}-${lang === "en" ? "en" : "pt"}`;
        const ready = () => page.locator('[data-slot="card-panel"]').waitFor();
        await shot(page, `visao-${n}.png`, async () => {
          await page.goto(`/tasks/board?card=${work}`);
          await page.waitForTimeout(400);
          await ready();
          await page.getByRole("tab", { name: /Visão geral|Overview/ }).click();
        });
        await shot(page, `atividade-${n}.png`, async () => {
          await page.goto(`/tasks/board?card=${review}`);
          await ready();
        });
        await shot(page, `comecar-${n}.png`, async () => {
          await page.goto(`/tasks/board?card=${start}`);
          await ready();
        });
        if (theme === "light" && lang === "pt-BR") {
          await shot(page, `entregas-${n}.png`, async () => {
            await page.goto(`/tasks/board?card=${review}`);
            await ready();
            await page.getByRole("tab", { name: /Entregas/ }).click();
          });
          await shot(page, `menu-${n}.png`, async () => {
            await page.goto(`/tasks/board?card=${work}`);
            await ready();
            await page
              .getByRole("button", { name: "Mais ações" })
              .locator("visible=true")
              .first()
              .click();
          });
          if (w !== 390) {
            await shot(page, `projeto-${n}.png`, async () => {
              await page.goto(`/tasks/board?project=${projectId}`);
              await page.getByText("Nada deste projeto aqui").first().waitFor();
            });
            await shot(page, `soltar-${n}.png`, async () => {
              await page.goto("/tasks/board");
              const a = await page
                .locator(`[data-card="${work}"]`)
                .boundingBox();
              const b = await page
                .locator('section[data-column="in_review"]')
                .boundingBox();
              await page.mouse.move(a!.x + 60, a!.y + 40);
              await page.mouse.down();
              await page.mouse.move(a!.x + 90, a!.y + 60, { steps: 4 });
              await page.mouse.move(b!.x + 80, b!.y + 260, { steps: 8 });
            });
            await page.keyboard.press("Escape");
            await page.mouse.move(5, 5);
            await page.mouse.up();
          }
        }
        await ctx.close();
      }
  await browser.close();
}, 600_000);
