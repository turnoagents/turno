import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * The captures for #486: a conversation with long messages, 390 in light/dark and pt/en, at the
 * top, scrolled, and with the keyboard's visible area; plus 1440 showing the desktop unchanged.
 *
 * The keyboard is the same emulation as the acceptance test: a `visualViewport` whose height the
 * test shrinks, with the layout viewport still at 844 — exactly the two numbers iOS reports. It
 * does not draw an iOS keyboard; the 390×520 image is the area a person sees above it.
 */

const BASE = e2eConfig.baseURL;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const LAST = "msg-486-shot-last";
const SHOTS =
  process.env.CAPTURES_486 ?? join(import.meta.dir, "../../.e2e-captures/486");

let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
let channelId = "";

function psql(sql: string): void {
  const container = process.env.E2E_DB_CONTAINER;
  const database = process.env.E2E_DB_NAME;
  const user = process.env.E2E_DB_USER;
  const password = process.env.E2E_DB_PASSWORD;
  if (!container || !database || !user || !password)
    throw new Error("the e2e database environment is incomplete");
  const result = spawnSync({
    cmd: [
      "docker",
      "exec",
      "-e",
      `PGPASSWORD=${password}`,
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      user,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
}

function messages(): unknown[] {
  const prose = [
    "O relatório da semana está pronto. O ponto principal é que a página de projetos voltou a carregar em menos de dois segundos, e o motivo foi a consulta de conversas que rodava duas vezes por cartão.",
    "",
    "O que mudou:",
    "",
    "- a lista passou a reutilizar a primeira leitura;",
    "- o painel não pede novamente o que já está na tela;",
    "- a prévia de arquivo tem o próprio estado de carregamento.",
    "",
    "Nada disso toca o que já estava publicado; é só a próxima entrega.",
  ].join("\n");
  return [
    {
      id: "msg-486-shot-user-1",
      role: "user",
      content: "Como ficou o relatório da semana?",
    },
    { id: "msg-486-shot-bot-1", role: "assistant", content: prose },
    {
      id: "msg-486-shot-user-2",
      role: "user",
      content: "E o que falta para fechar?",
    },
    {
      id: "msg-486-shot-bot-2",
      role: "assistant",
      content: `${prose}\n\nFalta só revisar o texto de abertura.`,
    },
    { id: "msg-486-shot-user-3", role: "user", content: "Pode revisar agora." },
    {
      id: LAST,
      role: "assistant",
      content: `${prose}\n\nO texto de abertura está revisado e o relatório pode ir.`,
    },
  ];
}

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
  await page
    .locator('input[type="email"]')
    .waitFor({ state: "visible", timeout: 120_000 });
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();

  const session = (await (
    await page.request.get(`${BASE}/api/auth/get-session`)
  ).json()) as { user?: { id?: string } };
  const userId = session.user?.id;
  if (!userId) throw new Error("the admin session has no user id");

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Marta",
      roleDescription: "Responde com calma.",
      title: "Conversa longa",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  const agentId = ((await created.json()) as { agent: { id: string } }).agent
    .id;

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;

  const threadId = `thread-486-shots-${Date.now()}`;
  const json = JSON.stringify(messages()).replaceAll("'", "''");
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;
     insert into local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
     values ('${threadId}', '${userId}', '${agentId}', 'Conversa da #486', false, now(), now(), now())
     on conflict (id) do nothing;
     insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
     values ('run_486_shots', '${threadId}', '${agentId}', 'done', '[]'::jsonb, '${json}'::jsonb, now())
     on conflict (run_id) do update set messages = excluded.messages, status = 'done'`,
  );
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

async function iphone(theme: "light" | "dark", locale: "pt-BR" | "en") {
  const context = await browser.newContext({
    baseURL: BASE,
    colorScheme: theme,
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
    locale,
    storageState: adminState,
    userAgent: IPHONE,
    viewport: { height: 844, width: 390 },
  });
  await context.addInitScript(
    (value: { theme: string; locale: string }) => {
      Object.defineProperty(navigator, "userAgentData", {
        configurable: true,
        get: () => undefined,
      });
      Object.defineProperty(navigator, "standalone", {
        configurable: true,
        get: () => true,
      });
      localStorage.setItem("openbot-theme", value.theme);
      localStorage.setItem("openbot.locale", value.locale);

      class KeyboardViewport {
        height = window.innerHeight;
        offsetTop = 0;
        width = window.innerWidth;
        listeners = new Map<string, Set<() => void>>();

        addEventListener(type: string, listener: () => void) {
          const set = this.listeners.get(type) ?? new Set();
          set.add(listener);
          this.listeners.set(type, set);
        }

        removeEventListener(type: string, listener: () => void) {
          this.listeners.get(type)?.delete(listener);
        }
      }

      const viewport = new KeyboardViewport();
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        value: viewport,
      });
      (window as unknown as { __keyboard: KeyboardViewport }).__keyboard =
        viewport;
    },
    { locale, theme },
  );
  return context;
}

async function keyboard(page: Page, height: number) {
  await page.evaluate((value) => {
    const viewport = (
      window as unknown as {
        __keyboard: { listeners: Map<string, Set<() => void>>; height: number };
      }
    ).__keyboard;
    viewport.height = value;
    for (const listener of viewport.listeners.get("resize") ?? []) listener();
  }, height);
}

async function scrollTo(page: Page, top: number) {
  await page.evaluate((value) => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
    if (scroller) scroller.scrollTop = value;
  }, top);
  await page.waitForTimeout(250);
}

const shot = (
  page: Page,
  name: string,
  clip?: { width: number; height: number },
) =>
  page.screenshot({
    path: join(SHOTS, `${name}.png`),
    ...(clip ? { clip: { x: 0, y: 0, ...clip } } : {}),
  });

test("#486: 390 light/dark pt/en, top, scrolled and above the keyboard; 1440 unchanged", async () => {
  for (const theme of ["light", "dark"] as const) {
    for (const locale of ["pt-BR", "en"] as const) {
      const suffix = `390-${theme === "dark" ? "escuro" : "claro"}-${locale === "pt-BR" ? "pt" : "en"}`;
      const context = await iphone(theme, locale);
      const page = await context.newPage();
      try {
        await page.goto(`${BASE}/channel/${channelId}`, {
          waitUntil: "domcontentloaded",
        });
        await page
          .locator(`[data-message-id="${LAST}"]`)
          .waitFor({ timeout: 60_000 });
        await page.waitForTimeout(900);

        await scrollTo(page, 0);
        await shot(page, `486-topo-${suffix}`);

        await scrollTo(page, 420);
        await shot(page, `486-rolada-${suffix}`);

        await scrollTo(page, 100000);
        await page.locator('[data-slot="composer-input"]').click();
        await keyboard(page, 520);
        await page.waitForFunction(
          () => document.documentElement.dataset.phoneKeyboard === "open",
        );
        await page.waitForTimeout(250);
        await shot(page, `486-teclado-${suffix}`, { height: 520, width: 390 });
      } finally {
        await context.close();
      }

      const desktop = await browser.newContext({
        baseURL: BASE,
        colorScheme: theme,
        locale,
        storageState: adminState,
        viewport: { height: 900, width: 1440 },
      });
      const wide = await desktop.newPage();
      try {
        await wide.addInitScript(
          (value: { theme: string; locale: string }) => {
            localStorage.setItem("openbot-theme", value.theme);
            localStorage.setItem("openbot.locale", value.locale);
          },
          { locale, theme },
        );
        await wide.goto(`${BASE}/channel/${channelId}`, {
          waitUntil: "domcontentloaded",
        });
        await wide
          .locator(`[data-message-id="${LAST}"]`)
          .waitFor({ timeout: 60_000 });
        await wide.waitForTimeout(700);
        await shot(
          wide,
          `486-1440-${theme === "dark" ? "escuro" : "claro"}-${locale === "pt-BR" ? "pt" : "en"}`,
        );
      } finally {
        await desktop.close();
      }
    }
  }
}, 300_000);
