import { afterAll, beforeAll, expect, test } from "bun:test";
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
 * #492: the home on the phone.
 *
 * The list of every agent owns the page's scrolling, ordered by the main conversation each card
 * opens; the title and the composer stay put. 22 agents make the internal scroll, the end of the
 * list clearing the tab bar, and a long name visible. The same run clicks a card, opens the
 * keyboard, checks the short screen falls back to the page, captures the list at the top and the
 * end, and records the capsule moving between two tabs. The last-message line, its time and the
 * unread dot are the CEO-approved row that waits for the Figma code; they are not in this batch.
 */

const BASE = e2eConfig.baseURL;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const SHOTS =
  process.env.CAPTURES_492 ?? join(import.meta.dir, "../../.e2e-captures/492");
const LONG_NAME = "Agente 01 — Planejamento e Pesquisa de Mercado";

let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
const agentIds: string[] = [];
const mains: Record<string, string> = {};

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

const ACCOUNTS = {
  accounts: [
    {
      accountIdentifier: null,
      createdAt: "2026-11-10T10:00:00.000Z",
      id: "11111111-1111-4111-8111-111111111111",
      kind: "api_key",
      label: "Conta do teste",
      lastError: null,
      pausedUntil: null,
      priority: 0,
      provider: "commandcode",
      status: "ok",
      vendor: "commandcode",
    },
  ],
  strategies: { commandcode: "fill_first" },
};

const CONNECTIONS = {
  connections: [
    {
      connectedAt: "2026-11-10T10:00:00.000Z",
      holder: "person",
      revoked: false,
      scope: "",
      serverId: "mock-app",
    },
  ],
  redirectUri: null,
};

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

  for (let i = 1; i <= 22; i++) {
    const name = i === 1 ? LONG_NAME : `Agente ${String(i).padStart(2, "0")}`;
    const created = await page.request.post(`${BASE}/api/agents`, {
      data: {
        name,
        roleDescription: "Responde com calma.",
        title: `Cargo ${String(i).padStart(2, "0")}`,
        visibility: "private",
      },
    });
    if (![200, 201].includes(created.status()))
      throw new Error(`agent ${i}: ${created.status()}`);
    const id = ((await created.json()) as { agent: { id: string } }).agent.id;
    agentIds.push(id);
    if (i <= 21) {
      const main = await page.request.get(`${BASE}/api/channels/${id}/main`);
      if (!main.ok()) throw new Error(`main ${i}: ${main.status()}`);
      mains[id] = (
        (await main.json()) as { channel: { id: string } }
      ).channel.id;
    }
  }

  const updates: string[] = [];
  for (let i = 1; i <= 20; i++) {
    const id = agentIds[i - 1] ?? "";
    const channel = mains[id] ?? "";
    const preview =
      i === 1
        ? "Mensagem 01: o relatório da semana está pronto e o texto de abertura foi revisado com calma, sem cortar palavras."
        : `Mensagem ${String(i).padStart(2, "0")}: uma linha de prévia desta conversa.`;
    updates.push(
      `update channels set last_message = '${preview.replaceAll("'", "''")}', last_message_at = now() - interval '${i} minutes', last_message_agent_id = '${id}' where id = '${channel}';`,
    );
    updates.push(
      `update channel_memberships set last_read_at = ${i <= 10 ? "null" : "now()"} where channel_id = '${channel}';`,
    );
  }
  // 21 has a main and no message; 22 has no main at all.
  psql(updates.join("\n"));
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

/** A phone (or a wide window) with the checklist complete through the two reads it asks for. */
async function contextFor({
  height = 844,
  width = 390,
  theme = "light",
  locale = "pt-BR",
  complete = true,
  fakeKeyboard = false,
  video,
}: {
  height?: number;
  width?: number;
  theme?: "light" | "dark";
  locale?: "pt-BR" | "en";
  complete?: boolean;
  fakeKeyboard?: boolean;
  video?: string;
} = {}) {
  const context = await browser.newContext({
    baseURL: BASE,
    colorScheme: theme,
    deviceScaleFactor: width === 390 ? 3 : 1,
    hasTouch: width === 390,
    isMobile: width === 390,
    locale,
    ...(video ? { recordVideo: { dir: video, size: { height, width } } } : {}),
    storageState: adminState,
    userAgent: width === 390 ? IPHONE : undefined,
    viewport: { height, width },
  });
  if (complete) {
    await context.route("**/api/me/model-accounts", (route) =>
      route.fulfill({ json: ACCOUNTS }),
    );
    await context.route("**/api/plugins/connections", (route) =>
      route.fulfill({ json: CONNECTIONS }),
    );
  }
  await context.addInitScript(
    (value: {
      keyboard: boolean;
      locale: string;
      theme: string;
      mobile: boolean;
    }) => {
      if (value.mobile) {
        Object.defineProperty(navigator, "userAgentData", {
          configurable: true,
          get: () => undefined,
        });
        Object.defineProperty(navigator, "standalone", {
          configurable: true,
          get: () => true,
        });
      }
      localStorage.setItem("openbot.locale", value.locale);
      localStorage.setItem("openbot-theme", value.theme);
      if (value.keyboard) {
        /*
         * The keyboard, as Safari reports it: the layout stays 844 and `visualViewport` shrinks.
         * The hook adds its own resize listener; the test drives it through `__keyboard`.
         */
        let height = window.innerHeight;
        const listeners = new Map<string, Set<() => void>>();
        Object.defineProperty(window, "visualViewport", {
          configurable: true,
          value: {
            get height() {
              return height;
            },
            offsetTop: 0,
            width: window.innerWidth,
            addEventListener(type: string, listener: () => void) {
              const set = listeners.get(type) ?? new Set();
              set.add(listener);
              listeners.set(type, set);
            },
            removeEventListener(type: string, listener: () => void) {
              listeners.get(type)?.delete(listener);
            },
          },
        });
        (window as unknown as { __keyboard: unknown }).__keyboard = {
          get height() {
            return height;
          },
          set height(value: number) {
            height = value;
          },
          listeners,
        };
      }
    },
    { keyboard: fakeKeyboard, locale, mobile: width === 390, theme },
  );
  return context;
}

async function home(context: BrowserContext) {
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="home-agents-list"]').waitFor({
    timeout: 60_000,
  });
  await page.waitForTimeout(700);
  return page;
}

const cards = (page: Page) =>
  page.locator('[data-testid="home-agents-list"] > li');

const ownBox = async (page: Page, selector: string) => {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  return box;
};

test("22 agents scroll inside the home while the title and the composer stay", async () => {
  const context = await contextFor({ fakeKeyboard: true });
  const page = await home(context);
  try {
    expect(await cards(page).count()).toBeGreaterThanOrEqual(22);
    const list = page.locator('[data-testid="home-agents-list"]');
    const before = await list.evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
    }));
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(await list.getAttribute("data-home-list")).toBe("scroll");

    /*
     * THE ORDER IS THE MAIN CONVERSATION'S (#492): agent 1 has the newest of the seeded messages,
     * 20 the oldest; 21 has a main with no message and 22 has no main, both at the end in the
     * roster's order. The card itself stays the one the app already had.
     */
    const names = await cards(page).evaluateAll((items) =>
      items.map((item) => (item as HTMLElement).innerText.split("\n")[0]),
    );
    expect(names[0]).toContain("Agente 01");
    expect(names[19]).toContain("Agente 20");
    /*
     * The built-in "Turno" agent has no conversation of its own and sits at the end with the two
     * seeded agents that have none: it is part of "every agent" and today's roster order.
     */
    expect(names[21]).toContain("Agente 21");
    expect(names[22]).toContain("Agente 22");

    const composer = await ownBox(page, '[data-slot="composer"]');
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(300);
    const composerAfter = await ownBox(page, '[data-slot="composer"]');
    expect(Math.abs(composerAfter.y - composer.y)).toBeLessThanOrEqual(1);
    const last = await cards(page).last().boundingBox();
    const bar = await ownBox(page, '[data-slot="phone-tabs"]');
    expect(last).not.toBeNull();
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(bar.y + 1);
  } finally {
    await context.close();
  }
}, 180_000);

test("a card opens the conversation it is for, not the settings", async () => {
  const context = await contextFor();
  const page = await home(context);
  try {
    const firstChannel = mains[agentIds[0] ?? ""] ?? "";
    const first = cards(page).first();
    expect(await first.innerText()).toContain("Agente 01");
    await first.getByRole("link").click();
    await page.waitForURL(`**/channel/${firstChannel}`, { timeout: 30_000 });
  } finally {
    await context.close();
  }
}, 120_000);

test("the keyboard shortens the list, not the page", async () => {
  const context = await contextFor({ fakeKeyboard: true });
  const page = await home(context);
  try {
    await page.locator('[data-slot="composer-input"]').click();
    const composerBefore = await ownBox(page, '[data-slot="composer"]');
    const listBefore = await ownBox(page, '[data-testid="home-agents-list"]');
    await page.evaluate(() => {
      const viewport = (
        window as unknown as {
          __keyboard: {
            height: number;
            listeners: Map<string, Set<() => void>>;
          };
        }
      ).__keyboard;
      viewport.height = 520;
      for (const listener of viewport.listeners.get("resize") ?? []) listener();
    });
    await page.waitForFunction(
      () => document.documentElement.dataset.phoneKeyboard === "open",
    );
    await page.waitForTimeout(200);
    const composer = await ownBox(page, '[data-slot="composer"]');
    const list = await ownBox(page, '[data-testid="home-agents-list"]');
    /*
     * THE HOME'S BOX IS AT THE TOP (#492): the title and the box stay, and the LIST takes the
     * visible viewport under them. The keyboard does not move the box; it shortens the list.
     */
    expect(Math.abs(composer.y - composerBefore.y)).toBeLessThanOrEqual(1);
    expect(composer.y + composer.height).toBeLessThanOrEqual(520);
    expect(list.height).toBeLessThan(listBefore.height);
    expect(list.y + list.height).toBeLessThanOrEqual(520 + 1);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  } finally {
    await context.close();
  }
}, 120_000);

test("a short screen falls back to the page scroll and keeps the start card", async () => {
  const short = await contextFor({ height: 500 });
  const shortPage = await home(short);
  try {
    expect(await shortPage.locator('[data-testid="start-card"]').count()).toBe(
      0,
    );
    expect(
      await shortPage
        .locator('[data-testid="home-agents-list"]')
        .getAttribute("data-home-list"),
    ).toBeNull();
  } finally {
    await short.close();
  }

  const guided = await contextFor({ complete: false });
  const guidedPage = await guided.newPage();
  await guidedPage.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await guidedPage.getByText("Para os seus agentes começarem").waitFor({
    timeout: 60_000,
  });
  expect(
    await guidedPage
      .locator('[data-testid="home-agents-list"]')
      .getAttribute("data-home-list"),
  ).toBeNull();
  await guided.close();
}, 180_000);

/**
 * THE CAPSULE IN MOTION (#492). The four frames the brief asks for — 0, 60, 120 and 200 ms after
 * the touch — plus a short video, in light and dark. The tab being pressed lights before the route
 * arrives; the capsule travels under the labels without crossing the conversation.
 */
test("a pílula desliza entre as abas: quadros 0/60/120/200 e vídeo", async () => {
  mkdirSync(SHOTS, { recursive: true });
  const combos = [
    { theme: "light", locale: "pt-BR", tone: "claro", lang: "pt" },
    { theme: "dark", locale: "pt-BR", tone: "escuro", lang: "pt" },
    { theme: "light", locale: "en", tone: "claro", lang: "en" },
    { theme: "dark", locale: "en", tone: "escuro", lang: "en" },
  ] as const;
  for (const combo of combos) {
    const tone = combo.tone;
    const raw = join(SHOTS, `pilula-brutos-${tone}-${combo.lang}`);
    mkdirSync(raw, { recursive: true });
    const context = await contextFor({
      locale: combo.locale,
      theme: combo.theme,
      video: raw,
    });
    const page = await home(context);
    const recording = page.video();
    const tasks = page
      .locator('[data-slot="phone-tabs"]')
      .getByRole("link", { name: /Tarefas|Tasks/ });
    const started = Date.now();
    await tasks.click();
    for (const at of [0, 60, 120, 200] as const) {
      const wait = at - (Date.now() - started);
      if (wait > 0) await Bun.sleep(wait);
      await page.screenshot({
        path: join(SHOTS, `492-pilula-${tone}-${combo.lang}-${at}ms.png`),
      });
    }
    await page.waitForTimeout(420);
    await context.close();
    const source = await recording?.path().catch(() => null);
    if (!source) {
      console.log(
        "PILULA-492",
        JSON.stringify({ combo: `${tone}-${combo.lang}`, mp4: null }),
      );
      continue;
    }
    const mp4 = join(SHOTS, `492-pilula-${tone}-${combo.lang}.mp4`);
    const converted = spawnSync({
      cmd: [
        "ffmpeg",
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        mp4,
      ],
      stdout: "pipe",
      stderr: "pipe",
    });
    console.log(
      "PILULA-492",
      JSON.stringify({
        combo: `${tone}-${combo.lang}`,
        mp4: converted.exitCode === 0 ? mp4 : null,
      }),
    );
  }
}, 180_000);

test("capturas 390 e 1440, claro/escuro pt/en, topo e fim", async () => {
  mkdirSync(SHOTS, { recursive: true });
  for (const width of [390, 1440] as const) {
    for (const theme of ["light", "dark"] as const) {
      for (const locale of ["pt-BR", "en"] as const) {
        const context = await contextFor({ locale, theme, width });
        const page = await home(context);
        try {
          await page.screenshot({
            path: join(
              SHOTS,
              `492-inicio-${width}-${theme === "dark" ? "escuro" : "claro"}-${locale === "pt-BR" ? "pt" : "en"}-topo.png`,
            ),
          });
          const list = page.locator('[data-testid="home-agents-list"]');
          await list.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          await page.waitForTimeout(250);
          await page.screenshot({
            path: join(
              SHOTS,
              `492-inicio-${width}-${theme === "dark" ? "escuro" : "claro"}-${locale === "pt-BR" ? "pt" : "en"}-fim.png`,
            ),
          });
          if (width === 390 && theme === "light" && locale === "pt-BR") {
            /*
             * THE TWO REVIEW POINTS (#492 v2), measured: the list reaches the bottom and slides
             * under the tab bar, and the end of its content clears the bar. The fade at the top
             * only exists once the list has scrolled.
             */
            const medidas = await page.evaluate(() => {
              const list = document.querySelector('[data-home-list="scroll"]');
              const tabs = document.querySelector('[data-slot="phone-tabs"]');
              const items = [...(list?.querySelectorAll(":scope > li") ?? [])];
              const last = items.at(-1) ?? null;
              const fade = list?.parentElement?.querySelector(
                "[aria-hidden].transition-opacity",
              );
              const box = (element: Element | null) => {
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                return {
                  bottom: Number(rect.bottom.toFixed(1)),
                  top: Number(rect.top.toFixed(1)),
                };
              };
              return {
                fadeOpacity: fade ? getComputedStyle(fade).opacity : null,
                last: box(last),
                list: box(list),
                scrollTop: list?.scrollTop ?? null,
                tabs: box(tabs),
                viewport: window.innerHeight,
              };
            });
            console.log("MEDIDAS-492", JSON.stringify(medidas));
            // The two numbers the review asked for: the list reaches the bottom of the screen and
            // the last card keeps 16 px to the pill, which is what `--phone-tab-clear` reserves.
            expect(medidas.list?.bottom).toBe(medidas.viewport);
            expect(
              Math.round(
                (medidas.tabs?.top ?? 0) - (medidas.last?.bottom ?? 0),
              ),
            ).toBe(16);
          }
        } finally {
          await context.close();
        }
      }
    }
  }

  // The short screen, the one where the list is closest to the pill.
  for (const theme of ["light", "dark"] as const) {
    const tone = theme === "dark" ? "escuro" : "claro";
    const context = await contextFor({ height: 667, theme, locale: "pt-BR" });
    const page = await home(context);
    try {
      await page.screenshot({
        path: join(SHOTS, `492-inicio-667-${tone}-pt-topo.png`),
      });
      const list = page.locator('[data-testid="home-agents-list"]');
      await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await page.waitForTimeout(250);
      await page.screenshot({
        path: join(SHOTS, `492-inicio-667-${tone}-pt-fim.png`),
      });
    } finally {
      await context.close();
    }
  }
}, 300_000);
