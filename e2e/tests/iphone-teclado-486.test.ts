import { afterAll, beforeAll, expect, test } from "bun:test";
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
 * #486 on the mounted app: the installed iPhone's keyboard and its header.
 *
 * The iPhone is emulated the way a browser can emulate one: iPhone user agent, `standalone`, and a
 * `visualViewport` whose height the test can shrink — the same two numbers iOS reports when its
 * keyboard opens. The layout viewport stays at 844, as it does on the phone, so a shell sized by
 * `100svh` would leave the composer at the bottom of 844 and the header off screen.
 *
 * The conversation holds long seeded messages, because an empty transcript cannot tell whether the
 * last message stayed in view.
 */

const BASE = e2eConfig.baseURL;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const LAST = "msg-486-last";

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

/** Six long turns: enough for the transcript to scroll, with a paragraph, a list and code. */
function seededMessages(): unknown[] {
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
      id: "msg-486-user-1",
      role: "user",
      content: "Como ficou o relatório da semana?",
    },
    { id: "msg-486-bot-1", role: "assistant", content: prose },
    {
      id: "msg-486-user-2",
      role: "user",
      content: "E o que falta para fechar?",
    },
    {
      id: "msg-486-bot-2",
      role: "assistant",
      content: `${prose}\n\nFalta só revisar o texto de abertura.`,
    },
    {
      id: "msg-486-user-3",
      role: "user",
      content: "Pode revisar agora.",
    },
    {
      id: LAST,
      role: "assistant",
      content: `${prose}\n\nO texto de abertura está revisado e o relatório pode ir.`,
    },
  ];
}

beforeAll(async () => {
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

  const threadId = `thread-486-${Date.now()}`;
  const messages = JSON.stringify(seededMessages()).replaceAll("'", "''");
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;
     insert into local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
     values ('${threadId}', '${userId}', '${agentId}', 'Conversa da #486', false, now(), now(), now())
     on conflict (id) do nothing;
     insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
     values ('run_486_seed', '${threadId}', '${agentId}', 'done', '[]'::jsonb, '${messages}'::jsonb, now())
     on conflict (run_id) do update set messages = excluded.messages, status = 'done'`,
  );

  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

/** A browser context whose `visualViewport` the test can shrink like a keyboard. */
async function iphone() {
  const context = await browser.newContext({
    baseURL: BASE,
    hasTouch: true,
    isMobile: true,
    locale: "pt-BR",
    storageState: adminState,
    userAgent: IPHONE,
    viewport: { height: 844, width: 390 },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      get: () => undefined,
    });
    Object.defineProperty(navigator, "standalone", {
      configurable: true,
      get: () => true,
    });
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");

    class KeyboardViewport {
      height = window.innerHeight;
      offsetTop = 0;
      width = window.innerWidth;
      private listeners = new Map<string, Set<() => void>>();

      addEventListener(type: string, listener: () => void) {
        const set = this.listeners.get(type) ?? new Set();
        set.add(listener);
        this.listeners.set(type, set);
      }

      removeEventListener(type: string, listener: () => void) {
        this.listeners.get(type)?.delete(listener);
      }

      set(height: number, offsetTop = 0) {
        this.height = height;
        this.offsetTop = offsetTop;
        for (const listener of this.listeners.get("resize") ?? []) listener();
      }
    }

    const viewport = new KeyboardViewport();
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: viewport,
    });
    (window as unknown as { __keyboard: KeyboardViewport }).__keyboard =
      viewport;
  });
  return context;
}

/** Tells the app's `visualViewport` a new visible height, as the keyboard does. */
async function keyboard(page: Page, height: number, offsetTop = 0) {
  await page.evaluate(
    ({ height, offsetTop }) => {
      const viewport = (
        window as unknown as {
          __keyboard: { set: (h: number, top?: number) => void };
        }
      ).__keyboard;
      viewport.set(height, offsetTop);
    },
    { height, offsetTop },
  );
}

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).boundingBox();
  if (!found) throw new Error(`no box for ${selector}`);
  return found;
};

test("with the keyboard open the composer meets it and the header stays", async () => {
  const context = await iphone();
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .locator(`[data-message-id="${LAST}"]`)
      .waitFor({ timeout: 60_000 });
    const beforeKeyboard = await box(page, '[data-slot="composer"]');
    const closedGap = 844 - (beforeKeyboard.y + beforeKeyboard.height);

    // At the top the header has no line and still names the Bot; the haze is gone.
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      );
      if (scroller) scroller.scrollTop = 0;
    });
    await page.waitForFunction(
      () => !document.documentElement.hasAttribute("data-edge"),
    );
    const top = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(
        '[data-slot="phone-bar"]',
      );
      const trail = header?.querySelector<HTMLElement>(
        '[data-slot="page-trail"]',
      );
      return {
        border: header ? getComputedStyle(header).borderBottomColor : "",
        edge: document.documentElement.hasAttribute("data-edge"),
        trail: trail ? getComputedStyle(trail).opacity : "",
      };
    });
    expect(top.edge).toBe(false);
    expect(top.border).toBe("rgba(0, 0, 0, 0)");
    expect(top.trail).toBe("1");

    // Back to the end, where the last message and the hairline belong.
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await page.waitForFunction(
      () => document.documentElement.getAttribute("data-edge") === "scrolled",
    );

    await page.locator('[data-slot="composer-input"]').click();
    await page.waitForFunction(() =>
      Boolean(document.activeElement?.closest('[data-slot="composer"]')),
    );

    const bar = await box(page, '[data-slot="phone-bar"]');
    expect(bar.y).toBe(0);
    expect(bar.y + bar.height).toBeLessThanOrEqual(57);

    await keyboard(page, 520);
    await page.waitForFunction(
      () => document.documentElement.dataset.phoneKeyboard === "open",
    );
    // The shell changes this frame; the transcript is put back on its last row on the next.
    await page.waitForTimeout(200);

    const frame = await box(page, "[data-app-frame]");
    expect(frame.y).toBe(0);
    expect(Math.round(frame.height)).toBe(520);

    const composer = await box(page, '[data-slot="composer"]');
    const visibleBase = 520;
    const gap = visibleBase - (composer.y + composer.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(12);

    const openBar = await box(page, '[data-slot="phone-bar"]');
    expect(openBar.y).toBe(0);
    expect(openBar.y + openBar.height).toBeLessThanOrEqual(57);

    const last = await box(page, `[data-message-id="${LAST}"]`);
    // The last turn may be taller than the visible transcript, so what matters is that it reaches
    // the space between the header and the composer — not that its first line fits there.
    expect(last.y + last.height).toBeLessThanOrEqual(composer.y + 2);
    expect(last.y + last.height).toBeGreaterThan(
      openBar.y + openBar.height + 20,
    );

    // The top is a solid surface, not the glass edge that read as smoke on the phone.
    const solid = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(
        '[data-slot="phone-bar"]',
      );
      if (!header) return null;
      const before = getComputedStyle(header, "::before");
      const own = getComputedStyle(header);
      return {
        background: own.backgroundColor,
        border: own.borderBottomColor,
        before: before.display,
        backdrop: before.backdropFilter,
      };
    });
    expect(solid?.before).toBe("none");
    expect(solid?.background).not.toBe("rgba(0, 0, 0, 0)");
    // The transcript is at its end, so the fine line is there.
    expect(solid?.border).not.toBe("rgba(0, 0, 0, 0)");

    // Closing restores the full shell and the room under the field.
    await keyboard(page, 844, 120);
    await page.waitForFunction(
      () => document.documentElement.dataset.phoneKeyboard !== "open",
    );
    const closed = await page.evaluate(() => ({
      frame: document.querySelector("[data-app-frame]")?.getBoundingClientRect()
        .height,
      scrollY: window.scrollY,
      top: document.documentElement.style.getPropertyValue("--phone-vv-top"),
    }));
    expect(Math.round(closed.frame ?? 0)).toBe(844);
    expect(closed.scrollY).toBe(0);
    expect(closed.top).toBe("");
    const composerAfter = await box(page, '[data-slot="composer"]');
    expect(
      Math.abs(844 - (composerAfter.y + composerAfter.height) - closedGap),
    ).toBeLessThanOrEqual(1);
  } finally {
    await context.close();
  }
}, 180_000);

test("a field outside the conversation does not move the shell", async () => {
  const context = await iphone();
  const page = await context.newPage();
  try {
    // The home composer is a real field, but it is not an open conversation.
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-slot="composer-input"]').click();
    await keyboard(page, 520);
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(() =>
        document.documentElement.hasAttribute("data-phone-keyboard"),
      ),
    ).toBe(false);
  } finally {
    await context.close();
  }
}, 120_000);
