import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * The board of #229 on the current mounted app (post-#702/#703), against the real server and a
 * disposable Postgres. Cards are created through the screen ("Nova tarefa"), dragged between
 * columns, edited in `[data-slot="card-panel"]`, archived, filtered by project, and read back from
 * the API.
 */
const BASE = e2eConfig.baseURL;

type ApiCard = {
  id: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  labels: string[];
  dueOn: string | null;
  estimate: number | null;
  taskId?: string | null;
  assignee: { kind: string; id: string; name: string } | null;
};

let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    viewport: e2eConfig.desktop,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
}, 180_000);

afterAll(async () => {
  await browser?.close();
});

/** `expect.poll` is not in bun's expect: ask until the answer is the wanted one, or fail with what it was. */
async function eventually<T>(read: () => Promise<T>, wanted: T, ms = 15_000) {
  const end = Date.now() + ms;
  let last = await read();
  while (JSON.stringify(last) !== JSON.stringify(wanted) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    last = await read();
  }
  expect(last).toEqual(wanted);
}

const cards = async (): Promise<ApiCard[]> =>
  (
    (await (await page.request.get(`${BASE}/api/board/cards`)).json()) as {
      cards: ApiCard[];
    }
  ).cards;

const find = async (title: string) =>
  (await cards()).find((c) => c.title === title);

const column = (status: string) =>
  page.locator(`section[data-column="${status}"]`);

const panelLocator = () => page.locator('[data-slot="card-panel"]');

const NEW_IN: Record<string, RegExp> = {
  todo: /^A fazer$/,
  backlog: /^Pendências$/,
};

/** The board is on screen: its columns, or the empty page a workspace without tasks opens on. */
const boardReady = () =>
  page
    .getByRole("button", { name: /^Nova tarefa/ })
    .first()
    .waitFor();

/**
 * A task starts from its column's "+", which opens the panel of a new task on that column. The
 * empty page has no columns: its button opens the same panel, and the status is chosen there.
 */
async function addCard(status: string, title: string) {
  await boardReady();
  const plus = page
    .locator(`div[data-column="${status}"]`)
    .getByRole("button", { name: /^Nova tarefa em / });
  if (await plus.count()) await plus.click();
  else {
    await page
      .getByRole("button", { name: "Nova tarefa", exact: true })
      .first()
      .click();
    await page.getByRole("combobox", { name: "Situação" }).click();
    await page.getByRole("option", { name: NEW_IN[status] }).click();
  }
  await page.getByLabel("Título da nova tarefa").fill(title);
  await page.getByRole("button", { name: "Criar tarefa", exact: true }).click();
  await page.getByLabel("Título da nova tarefa").waitFor({ state: "detached" });
  await column(status).getByText(title, { exact: true }).waitFor();
}

async function openPanel(title: string) {
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: `Abrir ${title}` }).click();
  const panel = panelLocator();
  await panel.waitFor();
  return panel;
}

test("create, drag, open and edit a card through the screen", async () => {
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await boardReady();

  await addCard("todo", "Revisar o contrato do cliente");
  await addCard("backlog", "Preparar a reunião de segunda");

  let all = await cards();
  const first = all.find((c) => c.title === "Revisar o contrato do cliente");
  expect(first?.status).toBe("todo");
  expect(first?.code).toMatch(/^TUR-\d+$/);

  // Drag to another column: the status changes on the server.
  await page.locator(`[data-card="${first?.id}"]`).dragTo(column("in_review"));
  await eventually(
    async () => (await cards()).find((c) => c.id === first?.id)?.status,
    "in_review",
  );

  // Open it in the side panel and edit the fields.
  await page
    .getByRole("button", { name: "Abrir Revisar o contrato do cliente" })
    .click();
  const panel = panelLocator();
  await panel.waitFor();
  await panel.getByRole("combobox", { name: "Prioridade" }).click();
  await page.getByRole("option", { name: "Alta" }).click();
  await panel.getByRole("button", { name: "Adicionar etiqueta" }).click();
  await panel.getByLabel("Adicionar etiqueta").fill("Jurídico");
  await page.keyboard.press("Enter");
  await panel.getByLabel("Prazo").fill("20/11/2026");
  await panel.getByLabel("Prazo").blur();
  await panel.getByRole("combobox", { name: "Responsável" }).click();
  await page.getByRole("option").nth(1).click();

  await eventually(
    async () => {
      const card = (await cards()).find((c) => c.id === first?.id);
      return JSON.stringify({
        priority: card?.priority,
        labels: card?.labels,
        dueOn: card?.dueOn,
        assigned: card?.assignee !== null,
      });
    },
    JSON.stringify({
      priority: "alta",
      labels: ["Jurídico"],
      dueOn: "2026-11-20",
      assigned: true,
    }),
  );

  // Close the panel and delete the second card via the card menu.
  await page.keyboard.press("Escape");
  const second = all.find((c) => c.title === "Preparar a reunião de segunda");
  await page.locator(`[data-card="${second?.id}"]`).hover();
  await page
    .getByRole("button", { name: "Ações para Preparar a reunião de segunda" })
    .click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  // No question asked: the delete waits out its Undo, then happens.
  await eventually(
    async () =>
      (await cards()).some((c) => c.title === "Preparar a reunião de segunda"),
    false,
  );
  all = await cards();
  expect(all.some((c) => c.id === first?.id)).toBe(true);
}, 180_000);

test("Start with an agent makes the task, moves the card to In progress and opens its conversation", async () => {
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await addCard("todo", "Conferir os boletos do mês");
  const panel = await openPanel("Conferir os boletos do mês");
  await panel.getByRole("combobox", { name: "Responsável" }).click();
  await page.getByRole("option").filter({ hasText: "Agente" }).first().click();
  await eventually(
    async () => (await find("Conferir os boletos do mês"))?.assignee?.kind,
    "agent",
  );
  await panel.getByRole("button", { name: "Iniciar" }).click();
  await eventually(
    async () => (await find("Conferir os boletos do mês"))?.status,
    "in_progress",
  );
  const started = await find("Conferir os boletos do mês");
  expect(started?.taskId).toBeTruthy();
  await page.waitForURL(/\/channel\//);
}, 120_000);

test("Archive takes the card off the board and it does not come back on reload", async () => {
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await addCard("backlog", "Cartão para arquivar");
  const id = (await find("Cartão para arquivar"))?.id;
  await page.locator(`[data-card="${id}"]`).hover();
  await page
    .getByRole("button", { name: "Ações para Cartão para arquivar" })
    .click();
  await page.getByRole("menuitem", { name: "Arquivar" }).click();
  await eventually(
    async () => (await cards()).some((c) => c.title === "Cartão para arquivar"),
    false,
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await boardReady();
  expect(await page.locator(`[data-card="${id}"]`).count()).toBe(0);
  expect((await cards()).some((c) => c.id === id)).toBe(false);
}, 120_000);

test("a person can have a card, and the API says so", async () => {
  const people = (
    (await (await page.request.get(`${BASE}/api/board/assignees`)).json()) as {
      assignees: { kind: string; id: string; name: string }[];
    }
  ).assignees.filter((a) => a.kind === "person");
  expect(people.length).toBeGreaterThan(0);
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await addCard("todo", "Cartão de uma pessoa");
  const panel = await openPanel("Cartão de uma pessoa");
  await panel.getByRole("combobox", { name: "Responsável" }).click();
  await page
    .getByRole("option", { name: new RegExp(people[0]?.name ?? "") })
    .click();
  await eventually(async () => {
    const card = await find("Cartão de uma pessoa");
    return `${card?.assignee?.kind}:${card?.assignee?.id}`;
  }, `person:${people[0]?.id}`);
}, 120_000);

test("the keyboard moves a card: native drag has no keyboard, so the panel's Status field is the way", async () => {
  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await addCard("todo", "Cartão pelo teclado");
  await page.getByRole("button", { name: "Abrir Cartão pelo teclado" }).focus();
  await page.keyboard.press("Enter");
  const panel = panelLocator();
  await panel.waitFor();
  const status = panel.getByRole("combobox", { name: "Situação" });
  await status.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: "Concluído" }).waitFor();
  await page.getByRole("option", { name: "Concluído" }).focus();
  await page.keyboard.press("Enter");
  await eventually(
    async () => (await find("Cartão pelo teclado"))?.status,
    "done",
  );
}, 120_000);

test("the project filter keeps only that project's card, and the address keeps the filter", async () => {
  const stamp = Date.now().toString(36);
  const projectName = `Lançamento ${stamp}`;
  const inProject = `Revisar o texto da página de preços ${stamp}`;
  const outside = `Lista de contatos para o convite ${stamp}`;
  const project = await page.request.post(`${BASE}/api/projects`, {
    data: { name: projectName, icon: "rocket" },
  });
  expect(project.status()).toBe(201);
  const projectId = ((await project.json()) as { project: { id: string } })
    .project.id;
  for (const card of [
    { title: inProject, projectId },
    { title: outside, projectId: null },
  ]) {
    expect(
      (
        await page.request.post(`${BASE}/api/board/items`, { data: card })
      ).status(),
    ).toBe(201);
  }

  await page.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
  await page.getByText(inProject).waitFor();
  await page.getByText(outside).waitFor();

  await page.getByRole("combobox", { name: "Projeto" }).click();
  await page.getByRole("option", { name: projectName, exact: true }).click();
  await page.waitForURL(new RegExp(`project=${projectId}`));
  await page.getByText(inProject).waitFor();
  await page.getByText(outside).waitFor({ state: "detached" });

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText(inProject).waitFor();
  expect(await page.getByText(outside).count()).toBe(0);

  // The chosen project is a chip: taking it off brings the picker back.
  await page
    .getByRole("button", { name: `Parar de filtrar por ${projectName}` })
    .click();
  await page.getByRole("combobox", { name: "Projeto" }).click();
  await page.getByRole("option", { name: "Sem projeto", exact: true }).click();
  await page.getByText(outside).waitFor();
  expect(await page.getByText(inProject).count()).toBe(0);
}, 120_000);

/** WCAG contrast of an element's text against what is painted behind it, read from the page. */
async function textContrast(target: Page, selector: string) {
  return target.evaluate((css) => {
    const el = document.querySelector(css) as HTMLElement;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = (value: string, under?: number[]) => {
      context?.clearRect(0, 0, 1, 1);
      if (under && context) {
        context.fillStyle = `rgb(${under[0]} ${under[1]} ${under[2]})`;
        context.fillRect(0, 0, 1, 1);
      }
      if (context) context.fillStyle = value;
      context?.fillRect(0, 0, 1, 1);
      return Array.from(context?.getImageData(0, 0, 1, 1).data ?? [0, 0, 0, 0]);
    };
    const chain: HTMLElement[] = [];
    for (let node: HTMLElement | null = el; node; node = node.parentElement)
      chain.unshift(node);
    let back = [255, 255, 255];
    for (const node of chain) {
      const color = getComputedStyle(node).backgroundColor;
      const [r = 0, g = 0, b = 0, a = 0] = rgba(color, back);
      if (a > 0) back = [r, g, b];
    }
    const [r = 0, g = 0, b = 0] = rgba(getComputedStyle(el).color, back);
    const luminance = (c: number[]) => {
      const lin = c.map((v) => {
        const n = (v ?? 0) / 255;
        return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
      });
      return (
        0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0)
      );
    };
    const a = luminance([r, g, b]);
    const b2 = luminance(back);
    return (Math.max(a, b2) + 0.05) / (Math.min(a, b2) + 0.05);
  }, selector);
}

for (const theme of ["light", "dark"] as const) {
  test(`a person's initials on a card read at 4.5:1 or more (${theme})`, async () => {
    const ctx = await browser.newContext({
      viewport: e2eConfig.desktop,
    });
    await ctx.addCookies(await context.cookies());
    await ctx.addInitScript((value) => {
      localStorage.setItem("openbot.locale", "pt-BR");
      localStorage.setItem("openbot-theme", value);
    }, theme);
    const shot = await ctx.newPage();
    shot.setDefaultTimeout(10_000);
    await shot.goto(`${BASE}/tasks/board`, { waitUntil: "domcontentloaded" });
    await shot.locator("[data-person-avatar]").first().waitFor();
    const ratio = await textContrast(shot, "[data-person-avatar]");
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(
      await shot
        .locator("[data-person-avatar]")
        .first()
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
    ).toBeGreaterThanOrEqual(10);
    await ctx.close();
  }, 60_000);
}
