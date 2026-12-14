import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  webkit,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import { type Finger, finger, pixelSeeds } from "../support/fingers";

/**
 * #487 on the mounted app: the pull, the hold and the menu on an installed iPhone, and the desktop
 * still behaving as it did.
 *
 * THE PHONE IS EMULATED THE WAY A BROWSER CAN: iPhone user agent, `standalone`, a 390×844 viewport
 * with touch, and CDP touch events. The conversation is long and seeded, because the menu's edge
 * cases are the end of a long transcript and a message taller than the screen.
 */
const BASE = e2eConfig.baseURL;
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const SHOTS = process.env.CAPTURES_487 ?? join(tmpdir(), "e2e-487");
const SHOTS_490 = process.env.CAPTURES_490 ?? join(tmpdir(), "e2e-490");
mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let botId = "";
let accountId = "";
let channelId = "";
let threadId = "";
let groupChannelId = "";
let fluidChannelId = "";

function psql(sql: string): string {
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
      "-tAc",
      sql,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`psql failed: ${result.stderr.toString().slice(0, 500)}`);
  return result.stdout.toString().trim();
}

function addPoolEntry(identity: string, label: string): string {
  const homeRoot = process.env.HERMES_MODEL_ACCOUNTS_HOME;
  const source = process.env.HERMES_MODEL_ACCOUNTS_SOURCE;
  const python = process.env.HERMES_MODEL_ACCOUNTS_PYTHON;
  if (!homeRoot || !source || !python)
    throw new Error("the Hermes model-account runtime is not configured");
  const home = join(
    homeRoot,
    createHash("sha256").update(identity).digest("hex"),
  );
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, "config.yaml"),
    "auth:\n  adopt_external_logins: false\n",
    { mode: 0o600 },
  );
  const script = join(
    import.meta.dir,
    "../../server/scripts/hermes-model-accounts.py",
  );
  const payload = JSON.stringify({ apiKey: "fake-plan-key", label });
  const add = spawnSync({
    cmd: [
      "sh",
      "-c",
      `printf '%s' '${payload}' | HOME='${home}' HERMES_HOME='${home}' HERMES_DISABLE_LAZY_INSTALLS=1 '${python}' -I '${script}' '${source}' openai-codex add`,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (add.exitCode !== 0)
    throw new Error(
      `the fake plan was not added: ${add.stderr.toString().slice(0, 500)}`,
    );
  const parsed = JSON.parse(add.stdout.toString()) as { createdId?: string };
  if (!parsed.createdId) throw new Error("the fake plan returned no entry");
  return parsed.createdId;
}

const PROSE =
  "O relatório da semana está pronto. O ponto principal é que a página de projetos voltou a carregar em menos de dois segundos, e o motivo foi a consulta de conversas que rodava duas vezes por cartão.";
const CODE =
  '```\nconst consulta = await listarProjetos({ incluirArquivados: true, ordenarPor: "atualizadoEm", limite: 50 });\nconst total = consulta.items.length;\nconsole.log(total);\n```';
const TABLE =
  "| Página | Antes | Depois |\n| --- | --- | --- |\n| Projetos | 1,8 s | 1,2 s |\n| Conversas | 1,1 s | 0,8 s |";
const LONG = `${PROSE}\n\n${CODE}\n\n${TABLE}\n\nO que mudou:\n\n- a lista passou a reutilizar a primeira leitura;\n- o painel não pede novamente o que já está na tela;\n- a prévia de arquivo tem o próprio estado de carregamento.\n\nNada disso toca o que já estava publicado; é só a próxima entrega. ${PROSE}`;

function seedMessages(): unknown[] {
  return [
    {
      id: "msg-487-user-1",
      role: "user",
      content: "Como ficou o relatório da semana?",
    },
    { id: "msg-487-bot-1", role: "assistant", content: PROSE },
    { id: "msg-487-user-2", role: "user", content: "E o prazo?" },
    { id: "msg-487-bot-short", role: "assistant", content: "Sexta-feira." },
    { id: "msg-487-user-3", role: "user", content: "Pode revisar agora." },
    { id: "msg-487-bot-long", role: "assistant", content: LONG },
    { id: "msg-487-user-4", role: "user", content: "Obrigado." },
    {
      id: "msg-487-user-attach",
      role: "user",
      content: [
        { type: "text", text: "Segue o painel." },
        {
          type: "image",
          source: { type: "url", value: "/api/attachments/not-real" },
          metadata: { filename: "painel.png", mimeType: "image/png" },
        },
      ],
    },
    {
      id: "msg-487-bot-media",
      role: "assistant",
      content:
        "O painel está em [example.com/painel](https://example.com/painel).\n\n![Painel do relatório](https://example.com/painel.png)",
    },
    {
      id: "msg-487-bot-end",
      role: "assistant",
      content: "De nada. O relatório está pronto.",
    },
  ];
}

type Recorded = { path: string; body: Record<string, unknown> };

async function requests(): Promise<Recorded[]> {
  const response = await fetch(`${FAKE}/requests`);
  if (!response.ok) throw new Error(`fake model /requests: ${response.status}`);
  return ((await response.json()) as { requests: Recorded[] }).requests;
}

async function resetFake(): Promise<void> {
  const response = await fetch(`${FAKE}/reset`, { method: "POST" });
  if (!response.ok) throw new Error(`fake model /reset: ${response.status}`);
}

async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await probe();
  while (!done(last)) {
    if (Date.now() > deadline)
      throw new Error(`gave up waiting for ${what}; last: ${String(last)}`);
    await Bun.sleep(200);
    last = await probe();
  }
  return last;
}

beforeAll(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  context.setDefaultNavigationTimeout(90_000);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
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

  psql(
    `insert into model_accounts (owner_type, owner_user_id, provider, label, kind, pool_entry_id, priority, status)
     values ('person', '${userId}', 'openai-codex', 'Conta 1', 'subscription', '${addPoolEntry(`person:${userId}`, "Conta 1")}', 0, 'ok')`,
  );
  const listed = (await (
    await page.request.get(`${BASE}/api/me/model-accounts`)
  ).json()) as { accounts?: Array<{ id: string; provider: string }> };
  accountId =
    listed.accounts?.find((account) => account.provider === "openai-codex")
      ?.id ?? "";
  if (!accountId) throw new Error("the fake plan account is not listed");

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Marta",
      title: "Conversa longa",
      roleDescription: "Responde com calma.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  botId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const saved = await page.request.patch(`${BASE}/api/agents/${botId}`, {
    data: {
      model: { provider: "openai", model: "gpt-6-luna", accountId },
    },
  });
  if (!saved.ok()) throw new Error(`model: ${saved.status()}`);

  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [botId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  const body = (await channel.json()) as {
    channel: { id: string; threadId?: string };
  };
  channelId = body.channel.id;
  threadId = body.channel.threadId ?? "";
  if (!threadId) throw new Error("the channel has no thread");

  const messages = JSON.stringify(seedMessages()).replaceAll("'", "''");
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${channelId}', '${threadId}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;
     insert into local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
     values ('${threadId}', '${userId}', '${botId}', 'Conversa da #487', false, now(), now(), now())
     on conflict (id) do nothing;
     insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
     values ('run_487_seed', '${threadId}', '${botId}', 'done', '[]'::jsonb, '${messages}'::jsonb, now())
     on conflict (run_id) do update set messages = excluded.messages, status = 'done'`,
  );

  /*
   * THE 300-MESSAGE CONVERSATION (#487 fluidity). The gesture is measured where the transcript is
   * heavy, not on a demo with nine rows: the newest page is the one the finger reaches first.
   */
  const heavy = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [botId] },
  });
  if (![200, 201].includes(heavy.status()))
    throw new Error(`heavy channel: ${heavy.status()}`);
  const heavyBody = (await heavy.json()) as {
    channel: { id: string; threadId?: string };
  };
  fluidChannelId = heavyBody.channel.id;
  const heavyThread = heavyBody.channel.threadId ?? "";
  if (!heavyThread) throw new Error("the heavy channel has no thread");
  const heavyMessages = Array.from({ length: 300 }, (_, index) => ({
    id: `msg-487-fluid-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content:
      index % 10 === 9
        ? `${PROSE}\n\n${TABLE}\n\n${PROSE}`
        : `Mensagem ${index + 1} da conversa longa, com uma frase curta para rolar.`,
  }));
  const heavyRows = JSON.stringify(heavyMessages).replaceAll("'", "''");
  psql(
    `insert into intelligence_channel_mappings (user_id, channel_id, thread_id)
     values ('${userId}', '${fluidChannelId}', '${heavyThread}')
     on conflict (user_id, channel_id) do update set thread_id = excluded.thread_id;
     insert into local_thread (id, user_id, agent_id, name, archived, created_at, updated_at, last_run_at)
     values ('${heavyThread}', '${userId}', '${botId}', 'Conversa de 300', false, now(), now(), now())
     on conflict (id) do nothing;
     insert into local_thread_run (run_id, thread_id, agent_id, status, events, messages, created_at)
     values ('run_487_fluid', '${heavyThread}', '${botId}', 'done', '[]'::jsonb, '${heavyRows}'::jsonb, now())
     on conflict (run_id) do update set messages = excluded.messages, status = 'done'`,
  );

  /*
   * A group beside the conversation, for the review's group captures (#487 v2): two Bots and the
   * person's lines in the shared transcript. The Bots do not run; every row is seeded as answered.
   */
  const other = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Bento",
      title: "Revisão",
      roleDescription: "Revisa o texto.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(other.status()))
    throw new Error(`group agent: ${other.status()}`);
  const otherId = ((await other.json()) as { agent: { id: string } }).agent.id;
  const group = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [botId, otherId], title: "Time do relatório" },
  });
  if (![200, 201].includes(group.status()))
    throw new Error(`group: ${group.status()}`);
  groupChannelId = ((await group.json()) as { channel: { id: string } }).channel
    .id;
  psql(
    `insert into group_messages (id, channel_id, owner_user_id, agent_id, text, status, created_at) values
       ('msg-487-group-user-1', '${groupChannelId}', '${userId}', null, 'Pessoal, o relatório sai hoje?', 'completed', now() - interval '10 minutes'),
       ('msg-487-group-bot-1', '${groupChannelId}', '${userId}', '${botId}', 'Sai sim. Já estou na revisão final; falta só a tabela de tempos.', 'completed', now() - interval '9 minutes'),
       ('msg-487-group-bot-2', '${groupChannelId}', '${userId}', '${otherId}', 'Eu revisei a introdução. Está pronta.', 'completed', now() - interval '8 minutes'),
       ('msg-487-group-user-2', '${groupChannelId}', '${userId}', null, 'Ótimo, obrigado.', 'completed', now() - interval '7 minutes')`,
  );
  await context.close();
}, 300_000);

/** The desktop is the desktop it was: hover controls and the old dropdown, no touch overlay. */
test("desktop unchanged", async () => {
  const desktop = await browser.newContext({
    baseURL: BASE,
    storageState: adminState,
    viewport: e2eConfig.desktop,
  });
  desktop.setDefaultNavigationTimeout(90_000);
  const desk = await desktop.newPage();
  desk.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  desk.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  await desk.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await desk
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(desk);
  expect(await desk.locator('[data-slot="page-trail"]').count()).toBe(1);
  const desktopRow = row(desk, "msg-487-bot-short");
  await desktopRow.scrollIntoViewIfNeeded();
  await desktopRow.hover();
  await desktopRow.getByRole("button", { name: /^(Reagir|React)$/ }).waitFor();
  await desktopRow
    .getByRole("button", {
      name: /^(Mais opções da mensagem|More message options)$/,
    })
    .click();
  await desk
    .locator('[data-slot="dropdown-menu-content"]')
    .getByRole("menuitem", { name: "Copiar mensagem" })
    .waitFor();
  expect(await desk.locator('[data-slot="touch-menu-message"]').count()).toBe(
    0,
  );
  await desktop.close();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

async function iphone({
  theme = "light",
  locale = "pt-BR",
  height = 844,
  standalone = true,
  video,
}: {
  theme?: string;
  locale?: string;
  height?: number;
  /** False is the same phone in an ordinary browser tab, not the installed app. */
  standalone?: boolean;
  /** A directory, to record the page for the review videos. */
  video?: string;
} = {}) {
  const context = await browser.newContext({
    baseURL: BASE,
    hasTouch: true,
    isMobile: true,
    locale,
    permissions: ["clipboard-read", "clipboard-write"],
    ...(video
      ? { recordVideo: { dir: video, size: { height, width: 390 } } }
      : {}),
    storageState: adminState,
    userAgent: IPHONE,
    viewport: { height, width: 390 },
  });
  context.setDefaultNavigationTimeout(90_000);
  await context.addInitScript(
    (settings: { theme: string; locale: string; standalone: boolean }) => {
      Object.defineProperty(navigator, "userAgentData", {
        configurable: true,
        get: () => undefined,
      });
      Object.defineProperty(navigator, "standalone", {
        configurable: true,
        get: () => settings.standalone,
      });
      localStorage.setItem("openbot.locale", settings.locale);
      localStorage.setItem("openbot-theme", settings.theme);
    },
    { theme, locale, standalone },
  );
  return context;
}

type Cdp = Awaited<ReturnType<BrowserContext["newCDPSession"]>>;

async function touchStart(cdp: Cdp, x: number, y: number, at?: number) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ id: 1, x, y }],
    ...(at === undefined ? {} : { timestamp: at }),
  });
}

async function touchMove(cdp: Cdp, x: number, y: number, at?: number) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ id: 1, x, y }],
    ...(at === undefined ? {} : { timestamp: at }),
  });
}

async function touchEnd(cdp: Cdp, at?: number) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
    ...(at === undefined ? {} : { timestamp: at }),
  });
}

/** A touch drag with a few steps, as a finger produces. */
async function drag(
  cdp: Cdp,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 5,
) {
  await touchStart(cdp, from.x, from.y);
  for (let step = 1; step <= steps; step += 1) {
    await touchMove(
      cdp,
      from.x + ((to.x - from.x) * step) / steps,
      from.y + ((to.y - from.y) * step) / steps,
    );
    await Bun.sleep(16);
  }
}

async function hold(cdp: Cdp, x: number, y: number) {
  /*
   * 620ms IS THE FINGER, NOT THE THRESHOLD (#487). The menu opens at 430; a 520ms hold left 90ms
   * of margin, and under a loaded machine the timer and the touchend crossed. The finger still
   * holds still, and the extra 100ms separates the product's timer from the test's clock.
   */
  await touchStart(cdp, x, y);
  await Bun.sleep(620);
  await touchEnd(cdp);
  await Bun.sleep(250);
}

/**
 * The message can move (a reply, a send, a scroll): find it again before every hold.
 *
 * A retry, because the load on this Mac can delay the touchstart so far that the 430ms timer and
 * the touchend cross; the second hold re-measures the row and opens the menu. It is the same finger
 * and the same product rule, only the transport is different.
 */
async function holdMessage(page: Page, cdp: Cdp, id: string, vertical = 0.5) {
  const menu = page.locator('[data-slot="dialog-content"]');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const point = await center(page, id, 80, vertical);
    await hold(cdp, point.x, point.y);
    if ((await menu.count()) > 0) return;
    await page.waitForTimeout(350);
  }
}

const row = (page: Page, id: string) =>
  page.locator(`[data-message-id="${id}"]`);

/** The turn is over when the composer's Stop is gone; the scroller is then free to be moved. */
async function settle(page: Page) {
  await page
    .getByRole("button", { name: /^(Parar o agente|Stop the agent)$/ })
    .waitFor({ state: "hidden", timeout: 30_000 })
    .catch(() => undefined);
  await page.waitForTimeout(700);
}

async function center(page: Page, id: string, offsetX = 80, vertical = 0.5) {
  const bubble = page.locator(`[data-swipe-message="${id}"]`);
  if (vertical < 0.5) {
    await bubble.evaluate((element) =>
      element.scrollIntoView({ block: "start" }),
    );
  } else {
    await bubble.scrollIntoViewIfNeeded();
  }
  await page.waitForTimeout(200);
  const box = await bubble.boundingBox();
  /*
   * THE GROUP HAS ITS OWN SCROLLER (#487). The one-Bot transcript exposes
   * `[data-slot="message-scroller-viewport"]`; the group draws a plain scrolling div. The point is
   * limited to what the person sees either way, and the scroller is looked up from the bubble.
   */
  const slot = page.locator('[data-slot="message-scroller-viewport"]');
  let viewport = (await slot.count()) > 0 ? await slot.boundingBox() : null;
  if (!viewport) {
    viewport = await bubble.evaluate((element) => {
      for (let node = element.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY)) {
          const rect = node.getBoundingClientRect();
          if (rect.height > 0)
            return {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
            };
        }
      }
      /* A group short enough not to scroll: the window is the viewport. */
      return { x: 0, y: 0, width: innerWidth, height: innerHeight };
    });
  }
  const header = await page.locator('[data-slot="phone-bar"]').boundingBox();
  if (!box || !viewport) throw new Error(`no box for ${id}`);
  /*
   * A message taller than the screen has a box whose middle is off-screen, and a row scrolled to
   * the very top lands under the solid header: the finger has to land on the part the person sees.
   */
  const top = Math.max(
    box.y,
    viewport.y + 8,
    header ? header.y + header.height + 8 : 0,
  );
  const bottom = Math.min(
    box.y + box.height,
    viewport.y + viewport.height - 24,
  );
  return { x: box.x + offsetX, y: top + (bottom - top) * vertical };
}

/** A hold on the long answer's prose, never on its code block or table. */
async function holdParagraph(page: Page, cdp: Cdp, id: string) {
  const menu = page.locator('[data-slot="dialog-content"]');
  const bubble = page.locator(`[data-swipe-message="${id}"]`);
  await bubble.evaluate((element) =>
    element.scrollIntoView({ block: "start" }),
  );
  await page.waitForTimeout(250);
  const paragraph = bubble.locator("p").first();
  await paragraph.waitFor();
  const header = await page.locator('[data-slot="phone-bar"]').boundingBox();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const box = await paragraph.boundingBox();
    if (!box) throw new Error(`no paragraph box for ${id}`);
    const y = Math.max(
      box.y + box.height / 2,
      header ? header.y + header.height + 8 : 0,
    );
    await hold(cdp, box.x + Math.min(80, box.width / 2), y);
    if ((await menu.count()) > 0) return;
    await page.waitForTimeout(350);
  }
}

/**
 * The captures for the review: seven states at 390, light/dark in pt and en, plus the desktop's
 * unchanged normal and menu. Each state is produced by the same gestures the test above asserts.
 */
test("fluidez: 300 mensagens em CPU 4x, p95 <= 20ms e nenhuma tarefa longa", async () => {
  const raw = join(SHOTS, "videos-brutos-fluidez");
  mkdirSync(raw, { recursive: true });
  const context = await iphone({ video: raw });
  const page = await context.newPage();
  const recording = page.video();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.goto(`${BASE}/channel/${fluidChannelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .locator("[data-swipe-message]")
    .first()
    .waitFor({ timeout: 120_000 });
  await page.waitForTimeout(600);
  /*
   * THE PAGE LOADS THE NEWEST PAGE OF A 300-MESSAGE RUN. Which row that is depends on the server's
   * ordering; the drag needs the bottom row on screen, not a particular id.
   */
  await page
    .locator('[data-slot="message-scroller-viewport"]')
    .evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  /*
   * THE SCROLL'S OWN LAYOUT IS ALLOWED TO FINISH (#487). The transcript holds 300 rows; under 4x
   * the page is still laying out and settling seconds after the row appears, and its own long task
   * (and the menu timer, starved behind it) was being counted as the drag's. The loop waits until
   * the scroller's position, height and follow state stop changing for a second, then one more
   * second for the frame loop; a 113ms settle task then cannot be blamed on the finger.
   */
  let snapshot = "";
  for (let index = 0; index < 32; index += 1) {
    const now = await page.evaluate(() => {
      const scroller = document.querySelector(
        '[data-slot="message-scroller-viewport"]',
      ) as HTMLElement | null;
      if (!scroller) return "none";
      return `${scroller.scrollTop}/${scroller.scrollHeight}/${scroller.dataset.following}/${scroller.dataset.scrollable}`;
    });
    if (now === snapshot) break;
    snapshot = now;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(1_000);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

  /*
   * A TEXT ROW, NOT THE LAST ONE: message 300 in this run is a table, and its own sideways scroller
   * is not the gesture under test. Message 298 is prose.
   */
  const id = "msg-487-fluid-297";
  await page.locator(`[data-swipe-message="${id}"]`).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  /*
   * A WARM-UP TOUCH (#487). The first touch after a 300-message load pays the transcript's own
   * initial layout; under 4x it can take 600ms to deliver the first move, and the 430ms hold timer
   * would open the menu before the finger's movement is seen. The measured drag is the second one.
   */
  const warm = await center(page, id);
  await touchStart(cdp, warm.x, warm.y);
  for (let step = 1; step <= 8; step += 1) {
    await touchMove(cdp, warm.x + step * 8, warm.y + step * 0.2);
    await Bun.sleep(16);
  }
  await touchEnd(cdp);
  await page.waitForTimeout(600);
  await dismissMenu(page, cdp);
  await clearGestureState(page);
  await page.waitForTimeout(900);
  const start = await center(page, id);

  await page.evaluate(() => {
    type Fluidity = {
      frames: number[];
      long: number[];
      mutations: number;
      detail: string[];
      on: boolean;
    };
    const store = window as unknown as { __fluid?: Fluidity };
    const state: Fluidity = {
      frames: [],
      long: [],
      mutations: 0,
      detail: [],
      on: true,
    };
    store.__fluid = state;
    const tick = (time: number) => {
      if (!state.on) return;
      state.frames.push(time);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 50) state.long.push(Math.round(entry.duration));
        }
      }).observe({ entryTypes: ["longtask"] });
    } catch {
      // Long tasks are Chromium's; the frames still tell the story.
    }
    const scroller = document.querySelector(
      '[data-slot="message-scroller-viewport"]',
    );
    if (!scroller) return;
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "childList" || record.type === "characterData") {
          state.mutations += 1;
          continue;
        }
        if (
          record.type === "attributes" &&
          !["style", "data-swiping", "data-crossed", "data-decision"].includes(
            record.attributeName ?? "",
          )
        ) {
          state.mutations += 1;
          if (state.detail.length < 8)
            state.detail.push(
              `${record.attributeName}@${(record.target as Element).tagName}`,
            );
        }
      }
    }).observe(scroller, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
  });

  await installGestureProbe(page);
  await resetGestureProbe(page);
  /*
   * THE FINGER IS DISPATCHED INSIDE THE PAGE (#487). The CDP path under a loaded Mac delivered the
   * first touchmove 600ms late, after the 430ms hold timer, so the "drag" was a hold and the menu
   * mounted; that measures the test's transport, not the app. A synthetic TouchEvent with the same
   * fields the hook reads (a real TouchEvent cannot be built in some engines) runs on the page's
   * own clock, at 60fps, and every other part of the path — listeners, motion, React — is the app's.
   */
  await page.evaluate(
    async ({ id, x, y }) => {
      const row = document.querySelector(`[data-swipe-message="${id}"]`);
      if (!row) throw new Error("no row for the fluidity finger");
      const fire = (
        type: string,
        clientX: number,
        clientY: number,
        active: boolean,
      ) => {
        const point = { identifier: 7, target: row, clientX, clientY };
        const event = new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(event, "touches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "targetTouches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "changedTouches", { value: [point] });
        row.dispatchEvent(event);
      };
      fire("touchstart", x, y, true);
      for (let step = 1; step <= 60; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 18));
        fire("touchmove", x + step * 1.4, y + step * 0.1, true);
      }
    },
    { id, x: start.x, y: start.y },
  );
  const measured = await page.evaluate(() => {
    const state = (
      window as unknown as {
        __fluid?: {
          frames: number[];
          long: number[];
          mutations: number;
          detail: string[];
          on: boolean;
        };
      }
    ).__fluid;
    if (!state) return null;
    state.on = false;
    const gaps = state.frames
      .slice(1)
      .map((time, index) => time - (state.frames[index] ?? time));
    const sorted = [...gaps].sort((left, right) => left - right);
    const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)];
    return {
      frames: gaps.length,
      max: Math.round(sorted.at(-1) ?? 0),
      mutations: state.mutations,
      detail: state.detail,
      long: state.long,
      p95: Math.round(p95 ?? 0),
    };
  });
  await page.evaluate(
    ({ id }) => {
      const row = document.querySelector(`[data-swipe-message="${id}"]`);
      if (!row) return;
      const fire = (
        type: string,
        clientX: number,
        clientY: number,
        active: boolean,
      ) => {
        const point = { identifier: 7, target: row, clientX, clientY };
        const event = new TouchEvent(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "touches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "targetTouches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "changedTouches", { value: [point] });
        row.dispatchEvent(event);
      };
      fire("touchend", 0, 0, false);
    },
    { id },
  );
  console.log("FLUIDEZ-487", JSON.stringify(measured));
  expect(measured).not.toBeNull();
  if (!measured) return;
  expect(measured.long).toEqual([]);
  expect(measured.mutations).toBe(0);
  expect(measured.p95).toBeLessThanOrEqual(20);

  await clearGestureState(page);
  await context.close();
  const source = await recording?.path().catch(() => null);
  if (source) {
    const mp4 = join(videosDir(), "487-fluidez-300-cpu4x.mp4");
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
      "FLUIDEZ-VIDEO-487",
      JSON.stringify({ mp4: converted.exitCode === 0 ? mp4 : null }),
    );
  }
}, 600_000);

function videosDir(): string {
  const folder = join(SHOTS, "videos");
  mkdirSync(folder, { recursive: true });
  return folder;
}

/**
 * THE MOTION, RECORDED (#487 review). Six gestures in 390: a slow pull, a flick, a pull that gives
 * up, the hold, a reaction and the close. One video per theme and language, plus the still at the
 * moment that matters. The design's `abrir-menu.mp4` is the reference for feel, not for the loop.
 */
test("vídeos do gesto em 390: claro/escuro, pt/en", async () => {
  const combinations = [
    { theme: "light", locale: "pt-BR", tone: "claro", language: "pt" },
    { theme: "dark", locale: "pt-BR", tone: "escuro", language: "pt" },
    { theme: "light", locale: "en", tone: "claro", language: "en" },
    { theme: "dark", locale: "en", tone: "escuro", language: "en" },
  ] as const;
  const output = join(SHOTS, "videos");
  mkdirSync(output, { recursive: true });
  for (const combo of combinations) {
    const raw = join(SHOTS, `videos-brutos-${combo.tone}-${combo.language}`);
    mkdirSync(raw, { recursive: true });
    const context = await iphone({
      theme: combo.theme,
      locale: combo.locale,
      video: raw,
    });
    const page = await context.newPage();
    const recording = page.video();
    const cdp = await context.newCDPSession(page);
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByText("De nada. O relatório está pronto.").waitFor({
      timeout: 90_000,
    });
    await warmTranscript(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(900);
    const still = (state: string) =>
      join(
        output,
        `487-390-gesto-${state}-${combo.tone}-${combo.language}.png`,
      );

    // 1. A slow pull, the one the old 64px-on-release rule never accepted.
    const slow = await center(page, "msg-487-bot-short");
    await touchStart(cdp, slow.x, slow.y);
    for (let step = 1; step <= 14; step += 1) {
      await touchMove(cdp, slow.x + step * 7, slow.y + step * 0.3);
      if (step === 8) await page.screenshot({ path: still("puxando") });
      await Bun.sleep(38);
    }
    await touchEnd(cdp);
    await page.getByTestId("composer-reply").waitFor({ timeout: 5_000 });
    await page.waitForTimeout(350);
    await page.screenshot({ path: still("citacao") });
    await page
      .getByRole("button", { name: /Cancelar resposta|Cancel reply/ })
      .click();
    await page.waitForTimeout(450);

    // 2. A flick: 55px in about 50ms.
    const flick = await center(page, "msg-487-bot-short");
    await touchStart(cdp, flick.x, flick.y);
    await touchMove(cdp, flick.x + 20, flick.y);
    await page.screenshot({ path: still("flick") });
    await touchMove(cdp, flick.x + 55, flick.y);
    await touchEnd(cdp);
    await page.getByTestId("composer-reply").waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    await page
      .getByRole("button", { name: /Cancelar resposta|Cancel reply/ })
      .click();
    await page.waitForTimeout(450);

    // 3. A pull that gives up: forward to 60px, back to 10, release, no quote.
    const undone = await center(page, "msg-487-bot-short");
    await touchStart(cdp, undone.x, undone.y);
    for (let step = 1; step <= 10; step += 1) {
      await touchMove(cdp, undone.x + step * 6, undone.y);
      await Bun.sleep(25);
    }
    await page.screenshot({ path: still("desistindo") });
    for (let step = 9; step >= 1; step -= 1) {
      await touchMove(cdp, undone.x + step * 1.2, undone.y);
      await Bun.sleep(25);
    }
    await touchEnd(cdp);
    await page.waitForTimeout(500);
    expect(await page.getByTestId("composer-reply").count()).toBe(0);

    // 4. The hold: the menu, measured at its first frame.
    await holdMessage(page, cdp, "msg-487-bot-short");
    await page.locator('[data-slot="dialog-content"]').waitFor();
    await page.waitForTimeout(220);
    await page.screenshot({ path: still("menu") });

    // 5. A reaction from the pill.
    await page
      .locator('[data-slot="dialog-content"]')
      .getByRole("button", { name: /❤️/ })
      .click();
    await page.waitForTimeout(650);
    await page.screenshot({ path: still("reacao") });

    // 6. The close: the menu again, dismissed by a tap outside.
    await page.waitForTimeout(400);
    await holdMessage(page, cdp, "msg-487-bot-short");
    await page.locator('[data-slot="dialog-content"]').waitFor();
    await page.waitForTimeout(250);
    /* The scrim above the sheet, not the sheet's own buttons. */
    await touchStart(cdp, 20, 100);
    await touchEnd(cdp);
    await page.waitForTimeout(220);
    await page.screenshot({ path: still("fechando") });

    await context.close();
    const source = await recording?.path().catch(() => null);
    if (!source) {
      console.log(
        "VIDEO-487",
        JSON.stringify({ combo: combo.tone, error: "sem arquivo" }),
      );
      continue;
    }
    const target = join(
      output,
      `487-gesto-${combo.tone}-${combo.language}.mp4`,
    );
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
        target,
      ],
      stdout: "pipe",
      stderr: "pipe",
    });
    console.log(
      "VIDEO-487",
      JSON.stringify({
        combo: `${combo.tone}-${combo.language}`,
        mp4: converted.exitCode === 0 ? target : null,
        error:
          converted.exitCode === 0
            ? null
            : converted.stderr.toString().slice(0, 300),
      }),
    );
  }
}, 600_000);

/**
 * THE SHEET'S CAPTURES (#487 v3, Atlas). The four states the design names — open, more, group and
 * dragging — at 390, light and dark, pt and en, plus 667. The screenshots are the proof; the
 * functional tests below check the behaviour.
 */
test("folha: capturas 390, mais, grupo e arrasto", async () => {
  const combinations = [
    { theme: "light", locale: "pt-BR", tone: "claro", language: "pt" },
    { theme: "dark", locale: "pt-BR", tone: "escuro", language: "pt" },
    { theme: "light", locale: "en", tone: "claro", language: "en" },
    { theme: "dark", locale: "en", tone: "escuro", language: "en" },
  ] as const;
  for (const combo of combinations) {
    const context = await iphone({
      theme: combo.theme,
      locale: combo.locale,
    });
    const page = await context.newPage();
    page.on("pageerror", (error) =>
      console.log("PAGE-ERROR-487", error.message),
    );
    page.on("console", (message) => {
      if (message.type() === "error")
        console.log("PAGE-CONSOLE-487", message.text());
    });
    /* The fixture image and the attachment, so the sheet's captures show no broken tile. */
    for (const pattern of [
      "https://example.com/painel.png",
      "**/api/attachments/not-real",
    ]) {
      await page.route(pattern, (route) =>
        route.fulfill({
          status: 200,
          contentType: "image/png",
          body: readFileSync(
            join(import.meta.dir, "../fixtures/painel-487.png"),
          ),
        }),
      );
    }
    const cdp = await context.newCDPSession(page);
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText("De nada. O relatório está pronto.")
      .waitFor({ timeout: 90_000 });
    await warmTranscript(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(900);
    const name = (state: string) =>
      join(SHOTS, `folha-${state}-${combo.tone}-${combo.language}.png`);

    await holdMessage(page, cdp, "msg-487-bot-short");
    const menu = page.locator('[data-slot="dialog-content"]');
    await menu.waitFor();
    await page.waitForTimeout(400);
    expect(await page.getByTestId("composer-reply").count()).toBe(0);
    await page.screenshot({ path: name("aberta") });
    if (combo.tone === "claro" && combo.language === "pt") {
      /*
       * THE MEASURED TABLE (#487 v4, Atlas): the DOM against the Figma, not "looks right". The
       * expected numbers are the ESPEC's: 8 above the handle, 20 to the reactions, radius 28/16,
       * rows 52, divider 48 to the right edge, Corpo/Padrão at 15/22.
       */
      const medidas = await page.evaluate(() => {
        const menu = document.querySelector('[data-slot="dialog-content"]');
        if (!menu) return null;
        const rect = (element: Element | null) => {
          if (!element) return null;
          const box = element.getBoundingClientRect();
          return {
            x: Number(box.x.toFixed(1)),
            y: Number(box.y.toFixed(1)),
            w: Number(box.width.toFixed(1)),
            h: Number(box.height.toFixed(1)),
          };
        };
        const surface = menu.querySelector("[data-sheet-surface]");
        const bar = menu.querySelector("[data-sheet-bar]");
        const grid = menu.querySelector("[data-sheet-reactions]");
        const first = grid?.querySelector("button") ?? null;
        const block = menu.querySelector("[data-sheet-block]");
        const rows = [...(block?.querySelectorAll("[data-sheet-row]") ?? [])];
        const row = rows[0] ?? null;
        const second = rows[1] ?? null;
        const before = second ? getComputedStyle(second, "::before") : null;
        const style = (element: Element | null) =>
          element ? getComputedStyle(element) : null;
        return {
          block: rect(block),
          blockRadius: style(block)?.borderRadius,
          divider: before
            ? {
                color: before.backgroundColor,
                height: before.height,
                left: before.left,
                right: before.right,
              }
            : null,
          first: rect(first),
          gapBarGrid:
            bar && grid
              ? Number(
                  (
                    grid.getBoundingClientRect().top -
                    bar.getBoundingClientRect().bottom
                  ).toFixed(1),
                )
              : null,
          grid: rect(grid),
          handle: rect(bar),
          row: rect(row),
          rowFont: `${style(row)?.fontSize}/${style(row)?.lineHeight}`,
          surface: rect(surface),
          surfaceRadius: style(surface)?.borderRadius,
          topPad:
            surface && bar
              ? Number(
                  (
                    bar.getBoundingClientRect().top -
                    surface.getBoundingClientRect().top
                  ).toFixed(1),
                )
              : null,
        };
      });
      console.log("MEDIDAS-487", JSON.stringify(medidas));
    }

    // The 18 behind "more", in the same sheet.
    await menu
      .getByRole("button", { name: /Mais reações|More reactions/ })
      .click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: name("mais") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);

    // The group: no "Mark unread".
    await page.goto(`${BASE}/channel/${groupChannelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText("Eu revisei a introdução. Está pronta.")
      .waitFor({ timeout: 90_000 });
    await page.waitForTimeout(800);
    await holdMessage(page, cdp, "msg-487-group-bot-2");
    await menu.waitFor();
    await page.waitForTimeout(400);
    expect(
      await menu
        .getByRole("button", { name: /Marcar como não lido|Mark unread/ })
        .count(),
    ).toBe(0);
    await page.screenshot({ path: name("grupo") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    await context.close();
  }

  // A short screen (667) and a 390 phone mid-drag.
  const short = await iphone({ height: 667 });
  const shortPage = await short.newPage();
  for (const pattern of [
    "https://example.com/painel.png",
    "**/api/attachments/not-real",
  ]) {
    await shortPage.route(pattern, (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        body: readFileSync(join(import.meta.dir, "../fixtures/painel-487.png")),
      }),
    );
  }
  const shortCdp = await short.newCDPSession(shortPage);
  await shortPage.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await shortPage
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(shortPage);
  await shortPage.waitForTimeout(800);
  await holdMessage(shortPage, shortCdp, "msg-487-bot-end");
  await shortPage.locator('[data-slot="dialog-content"]').waitFor();
  await shortPage.waitForTimeout(400);
  await shortPage.screenshot({
    path: join(SHOTS, "folha-667-claro-pt.png"),
  });
  const handle = await shortPage.locator("[data-sheet-handle]").boundingBox();
  if (!handle) throw new Error("no sheet handle");
  const handleY = handle.y + handle.height / 2;
  await touchStart(shortCdp, handle.x + handle.width / 2, handleY);
  for (let step = 1; step <= 6; step += 1) {
    await touchMove(shortCdp, handle.x + handle.width / 2, handleY + step * 15);
    await Bun.sleep(24);
  }
  await shortPage.screenshot({
    path: join(SHOTS, "folha-arrastando-claro-pt.png"),
  });
  await touchEnd(shortCdp);
  await short.close();
}, 600_000);

test("folha com o teclado aberto: fecha o teclado e fica dentro da tela", async () => {
  const context = await iphone();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(1_000);
  /*
   * THE KEYBOARD IS THE COMPOSER'S, AND THE SHEET TAKES ITS PLACE (#487 folha). Focusing the box
   * first is what a person does; the sheet's open blurs the contenteditable, which is the event
   * that closes the iOS keyboard. The sheet then lives in the full viewport.
   */
  const composer = page
    .locator('[contenteditable="true"][role="textbox"]')
    .first();
  await composer.click();
  await composer.fill("rascunho");
  await holdMessage(page, cdp, "msg-487-bot-end");
  const menu = page.locator('[data-slot="dialog-content"]');
  await menu.waitFor();
  await page.waitForTimeout(350);
  const focused = await page.evaluate(
    () => document.activeElement?.getAttribute("role") ?? "",
  );
  expect(focused).not.toBe("textbox");
  const box = await menu.boundingBox();
  const reactions = await menu
    .getByRole("group", { name: /Reações|Reactions/ })
    .boundingBox();
  const last = await menu
    .getByRole("button", { name: /Selecionar texto|Select text/ })
    .boundingBox();
  if (!box || !reactions || !last)
    throw new Error("the sheet was not measured");
  expect(box.y).toBeGreaterThanOrEqual(8);
  expect(box.y + box.height).toBeLessThanOrEqual(844 - 8);
  expect(reactions.y + reactions.height).toBeLessThanOrEqual(last.y);
  expect(last.y + last.height).toBeLessThanOrEqual(844 - 8);
  await page.screenshot({
    path: join(SHOTS, "folha-teclado-claro-pt.png"),
  });
  await context.close();
}, 120_000);

test("puxar vira citação; soltar antes não; segurar abre o menu e cada ação funciona", async () => {
  const context = await iphone();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByText("De nada. O relatório está pronto.").waitFor({
    timeout: 90_000,
  });
  await warmTranscript(page);
  await page.waitForTimeout(1200);
  await installGestureProbe(page);

  // The header is the conversation's: name, model under it, one menu.
  expect(await page.locator('[data-slot="page-trail"]').count()).toBe(0);
  await page.getByText("Marta").first().waitFor();
  // The model lives under the name, and the bar has one "…" at the right.
  expect(
    await page
      .locator('[data-slot="phone-bar"] [data-slot="conversation-model"]')
      .count(),
  ).toBe(1);
  // Release before the threshold, slowly: 16px is neither 40px nor an 18px flick.
  const short = await center(page, "msg-487-bot-short");
  await touchStart(cdp, short.x, short.y);
  for (let step = 1; step <= 4; step += 1) {
    /*
     * 40ms, NOT 120 (#487). The pull is still slow (16px in 160ms), but the third move — the one
     * that clears the hold timer at 10px — now lands well before 430ms even when the machine
     * delays input; at 120ms it landed at 360 and a late delivery made the 16px pull a menu.
     */
    await Bun.sleep(40);
    await touchMove(cdp, short.x + step * 4, short.y);
  }
  await touchEnd(cdp);
  await page.waitForTimeout(300);
  expect(await page.getByTestId("composer-reply").count()).toBe(0);

  // A pull past 64px becomes a quote, and the next message carries it.
  await resetGestureProbe(page);
  await drag(cdp, short, { x: short.x + 90, y: short.y }, 5);
  await touchEnd(cdp);
  await page.waitForTimeout(200);
  console.log("PUXAR-487", JSON.stringify(await readGestureProbe(page)));
  await page.getByTestId("composer-reply").waitFor({ timeout: 5_000 });
  expect(await page.getByTestId("composer-reply").innerText()).toContain(
    "Respondendo a Marta",
  );
  expect(await page.getByTestId("composer-reply").innerText()).toContain(
    "Sexta-feira.",
  );
  await resetFake();
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.fill("Confirmado.");
  await page.keyboard.press("Enter");
  const sent = await until(
    "the quoted message to reach the model",
    requests,
    (all) => all.length > 0,
  );
  expect(JSON.stringify(sent[0]?.body)).toContain("Sexta-feira.");
  expect(JSON.stringify(sent[0]?.body)).toContain("Confirmado.");
  await settle(page);

  // Hold opens the menu; the emoji row is one line with 👍 and ✅ first.
  await holdMessage(page, cdp, "msg-487-bot-short");
  const menu = page.locator('[data-slot="dialog-content"]');
  await menu.waitFor();
  const emoji = menu
    .getByRole("group", { name: "Reações" })
    .getByRole("button");
  // Six reactions and the "+" (#487 menu v2); ✅ and 🙏 live in the grid behind it.
  /* Eleven reactions plus "more"; the 18 live behind it, in the same sheet. */
  expect(await emoji.count()).toBe(12);
  expect(await emoji.nth(0).innerText()).toBe("👍");
  expect(await emoji.nth(5).innerText()).toBe("🔥");
  expect(await emoji.nth(11).getAttribute("aria-label")).toMatch(
    /Mais reações|More reactions/,
  );
  await menu.getByRole("button", { name: "Responder" }).waitFor();
  await menu.getByRole("button", { name: "Copiar mensagem" }).waitFor();
  await menu.getByRole("button", { name: "Selecionar texto" }).waitFor();
  await menu.getByRole("button", { name: "Marcar como não lido" }).waitFor();

  // Every emoji uses the #474 path; 👍 leaves its chip and asks the Bot nothing.
  await menu.getByRole("button", { name: /👍/ }).click();
  await row(page, "msg-487-bot-short")
    .locator("button[aria-pressed]")
    .filter({ hasText: "👍" })
    .waitFor();
  /*
   * THE MENU IS FULLY GONE BEFORE THE NEXT HOLD (#487). The reaction closes it with a 140ms exit;
   * a hold started inside that animation landed on the scrim and the menu never opened.
   */
  await menu.waitFor({ state: "hidden" });
  await page.waitForTimeout(320);
  await holdMessage(page, cdp, "msg-487-bot-short");
  await menu.waitFor();

  // Reply from the menu, then put the quote away.
  await menu.getByRole("button", { name: "Responder" }).click();
  expect(await page.getByTestId("composer-reply").innerText()).toContain(
    "Respondendo a Marta",
  );
  await page
    .getByRole("button", { name: /Cancelar resposta|Cancel reply/ })
    .click();

  // Copy says Copiado and closes on its own.
  await holdMessage(page, cdp, "msg-487-bot-short");
  await page
    .locator('[data-slot="dialog-content"]')
    .getByRole("button", { name: "Copiar mensagem" })
    .click();
  await page
    .locator('[data-slot="dialog-content"]')
    .getByRole("button", { name: "Copiado" })
    .waitFor();
  await page.waitForTimeout(1_800);
  expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);

  // Select text leaves the browser's own selection on the words.
  await holdMessage(page, cdp, "msg-487-bot-short");
  await page
    .locator('[data-slot="dialog-content"]')
    .getByRole("button", { name: "Selecionar texto" })
    .click();
  await page.waitForTimeout(300);
  const selected = await page.evaluate(
    () => window.getSelection()?.toString() ?? "",
  );
  expect(selected).toContain("Sexta-feira.");
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  // Mark unread closes, and the next open says so.
  await holdMessage(page, cdp, "msg-487-bot-short");
  await page
    .locator('[data-slot="dialog-content"]')
    .getByRole("button", { name: "Marcar como não lido" })
    .click();
  await page.waitForTimeout(1_200);
  await holdMessage(page, cdp, "msg-487-bot-short");
  await page
    .locator('[data-slot="dialog-content"]')
    .getByRole("button", { name: "Marcado como não lido" })
    .waitFor();

  // A tap outside closes. Escape is the desktop keyboard's path, not the phone design's.
  await page.mouse.click(370, 90);
  await page.waitForTimeout(550);
  expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);

  /*
   * HOLDING AFTER A DRAG IS NOT A HOLD. A 12px move in one step decides the direction and clears
   * the timer, and stays under the 18px flick; if the loaded machine delivers that move after
   * 430ms, the product cannot know the finger moved and the menu opens — the drag must not quote.
   */
  const again = await center(page, "msg-487-bot-short");
  await drag(cdp, again, { x: again.x + 12, y: again.y }, 1);
  /* The finger goes up BEFORE any dismissal: a second touch while this one is down is invalid. */
  await touchEnd(cdp);
  await Bun.sleep(400);
  if ((await page.locator('[data-slot="dialog-content"]').count()) > 0) {
    console.log("LAG-487", "menu on a one-step 20px drag (input late)");
    await dismissMenu(page, cdp);
  }
  expect(await page.getByTestId("composer-reply").count()).toBe(0);

  // A vertical drag scrolls the transcript and never quotes.
  const scroller = page.locator('[data-slot="message-scroller-viewport"]');
  const before = await scroller.evaluate((element) => element.scrollTop);
  const mid = await center(page, "msg-487-bot-long", 100);
  await drag(cdp, mid, { x: mid.x, y: mid.y + 120 }, 6);
  await touchEnd(cdp);
  await page.waitForTimeout(500);
  const after = await scroller.evaluate((element) => element.scrollTop);
  expect(after).not.toBe(before);
  expect(await page.getByTestId("composer-reply").count()).toBe(0);

  // A code block at scrollLeft 0 belongs to the pull (#487 v2): only a scroller already moved
  // sideways keeps the gesture for itself.
  const code = row(page, "msg-487-bot-long").locator("pre").first();
  await code.scrollIntoViewIfNeeded();
  const codeBox = await code.boundingBox();
  if (!codeBox) throw new Error("no code block box");
  const codePoint = {
    x: codeBox.x + 40,
    y: codeBox.y + Math.min(30, codeBox.height / 2),
  };
  await drag(cdp, codePoint, { x: codePoint.x + 90, y: codePoint.y }, 4);
  await touchEnd(cdp);
  await page.getByTestId("composer-reply").waitFor({ timeout: 5_000 });
  await page
    .getByRole("button", { name: /Cancelar resposta|Cancel reply/ })
    .click();
  await page.waitForTimeout(250);

  // The sheet fits the screen with the long message too; it draws no preview of the message.
  await holdParagraph(page, cdp, "msg-487-bot-long");
  const longDialog = page.locator('[data-slot="dialog-content"]');
  await longDialog.waitFor();
  await page.waitForTimeout(250);
  const longBox = await longDialog.boundingBox();
  const longReactions = await longDialog
    .getByRole("group", { name: "Reações" })
    .boundingBox();
  const longReply = await longDialog
    .getByRole("button", { name: "Responder" })
    .boundingBox();
  if (!longBox || !longReactions || !longReply)
    throw new Error("the long message sheet was not measured");
  expect(longBox.y).toBeGreaterThanOrEqual(8);
  expect(longBox.y + longBox.height).toBeLessThanOrEqual(844 - 8);
  expect(longReactions.y + longReactions.height).toBeLessThanOrEqual(
    longReply.y,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(650);

  // The end of the screen: the sheet is anchored to the bottom, never off it.
  await row(page, "msg-487-bot-end").scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await holdMessage(page, cdp, "msg-487-bot-end");
  const endDialog = page.locator('[data-slot="dialog-content"]');
  await endDialog.waitFor();
  await page.waitForTimeout(250);
  const endBox = await endDialog.boundingBox();
  const endEmoji = await endDialog
    .getByRole("group", { name: "Reações" })
    .boundingBox();
  const endReply = await endDialog
    .getByRole("button", { name: "Responder" })
    .boundingBox();
  if (!endBox || !endEmoji || !endReply)
    throw new Error("the end sheet was not measured");
  expect(endBox.y).toBeGreaterThanOrEqual(8);
  expect(endBox.y + endBox.height).toBeLessThanOrEqual(844 - 8);
  expect(endEmoji.y + endEmoji.height).toBeLessThanOrEqual(endReply.y);
  expect(endReply.y + endReply.height).toBeLessThanOrEqual(844 - 8);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(650);

  // The left 16px are iOS's: a touch at x=8 on the row starts nothing.
  const swipe = page.locator('[data-swipe-message="msg-487-bot-short"]');
  const swipeBox = await swipe.boundingBox();
  if (!swipeBox) throw new Error("no bubble box for the edge test");
  const edge = { x: 8, y: swipeBox.y + swipeBox.height / 2 };
  await drag(cdp, edge, { x: edge.x + 90, y: edge.y }, 4);
  await touchEnd(cdp);
  await page.waitForTimeout(300);
  expect(await page.getByTestId("composer-reply").count()).toBe(0);

  // The bar's one menu holds the panel; this is the last phone check so it cannot steal a touch.
  await page
    .locator('[data-slot="phone-bar"]')
    .getByRole("button", { name: /Mais opções de Marta/ })
    .click();
  await page.getByRole("menuitem", { name: /painel/i }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(650);

  await context.close();

  // Desktop is the desktop it was: hover controls and the old dropdown, no touch overlay.
  const desktop = await browser.newContext({
    baseURL: BASE,
    storageState: adminState,
    viewport: e2eConfig.desktop,
  });
  desktop.setDefaultNavigationTimeout(90_000);
  const desk = await desktop.newPage();
  desk.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  desk.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  await desk.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await desk
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(desk);
  expect(await desk.locator('[data-slot="page-trail"]').count()).toBe(1);
  const desktopRow = row(desk, "msg-487-bot-short");
  await desktopRow.scrollIntoViewIfNeeded();
  await desktopRow.hover();
  await desktopRow.getByRole("button", { name: /^(Reagir|React)$/ }).waitFor();
  await desktopRow
    .getByRole("button", {
      name: /^(Mais opções da mensagem|More message options)$/,
    })
    .click();
  await desk
    .locator('[data-slot="dropdown-menu-content"]')
    .getByRole("menuitem", { name: "Copiar mensagem" })
    .waitFor();
  expect(await desk.locator('[data-slot="touch-menu-message"]').count()).toBe(
    0,
  );
  await desktop.close();
}, 300_000);

/**
 * THE FINGER TABLE (#487).
 *
 * THE SAME FINGERS ON THE BASE AND ON THE NEW HOOK. Each seed produces one path; the base and the
 * new code receive the identical 60 pulls, 60 scrolls and 24 holds. The base is expected to fail
 * here — that is the red table the brief asks for — and the new hook has to reach 58 pulls, zero
 * scrolls that quote, all scrolls moving the transcript, and 20 menus with zero pulls.
 */
function clampFinger(path: Finger): Finger {
  return {
    ...path,
    points: path.points.map((point) => ({
      ...point,
      x: Math.max(4, Math.min(386, point.x)),
      y: Math.max(4, Math.min(840, point.y)),
    })),
  };
}

async function playFinger(cdp: Cdp, raw: Finger) {
  const path = clampFinger(raw);
  const [first, ...rest] = path.points;
  if (!first) throw new Error("a finger with no start");
  /*
   * THE CDP TIMESTAMP IS THE FINGER'S, NOT THE PAGE'S PROCESSING TIME. Under load Chrome can hand a
   * touchmove to the page after the 420ms hold timer; without the real timestamp the hook cannot
   * tell a slow pull (whose move happened first) from a slide after the menu opened. The epoch is
   * in seconds, as `Input.dispatchTouchEvent` expects.
   */
  const epoch = Date.now();
  await touchStart(cdp, first.x, first.y, epoch / 1_000);
  let lag = 0;
  for (const point of rest) {
    const wait = point.t - (Date.now() - epoch);
    if (wait > 0) await Bun.sleep(wait);
    else lag = Math.max(lag, -wait);
    await touchMove(cdp, point.x, point.y, (epoch + point.t) / 1_000);
  }
  const last = path.points[path.points.length - 1];
  const requested = last?.t ?? 0;
  const actual = Date.now() - epoch;
  await touchEnd(cdp, (epoch + requested) / 1_000);
  /*
   * A MACHINE DELAY IS NOT A FINGER (#487). If the CDP delivered the path more than 20% late, the
   * attempt is marked and repeated instead of counted: a slow machine must not look like a bad
   * gesture, in either direction.
   */
  return {
    actual,
    lag,
    machine: actual > requested * 1.2 + 80 || lag > requested * 0.2 + 40,
    requested,
  };
}

/** A scroll path that can move from where the scroller is, mirroring the finger at an edge. */
async function scrollThatMoves(
  page: Page,
  seed: number,
  start: { x: number; y: number },
) {
  const scroller = page.locator('[data-slot="message-scroller-viewport"]');
  const state = await scroller.evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight,
  }));
  const path = finger("scroll", seed, start);
  const last = path.points[path.points.length - 1];
  if (!last) return path;
  const fingerDown = last.y > start.y;
  const blocked =
    (fingerDown && state.top <= 1) ||
    (!fingerDown && state.top >= state.max - 1);
  if (!blocked) return path;
  return {
    ...path,
    points: path.points.map((point) => ({
      ...point,
      y: start.y - (point.y - start.y),
    })),
  };
}

/**
 * Loads the transcript's earlier pages before a finger reaches for an old message.
 *
 * The two messages the #487 seed added (#487 addition) pushed `msg-487-bot-short` past the first
 * page: the transcript draws the newest page and loads the older one when the reader scrolls up.
 * The tests touch that message, so they scroll to the top once and back.
 */
async function warmTranscript(page: Page) {
  const scroller = page.locator('[data-slot="message-scroller-viewport"]');
  if ((await scroller.count()) === 0) return;
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForTimeout(600);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.waitForTimeout(300);
}

/** A point inside a target, kept to the part of it the person can see on the phone. */
async function pointIn(page: Page, selector: string, x = 0.5) {
  const element = page.locator(selector).first();
  await element.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(140);
  const box = await element.boundingBox();
  const viewport = await page
    .locator('[data-slot="message-scroller-viewport"]')
    .boundingBox();
  const header = await page.locator('[data-slot="phone-bar"]').boundingBox();
  if (!box || !viewport) throw new Error(`no box for ${selector}`);
  const top = Math.max(
    box.y,
    viewport.y + 8,
    header ? header.y + header.height + 8 : 0,
  );
  const bottom = Math.min(
    box.y + box.height,
    viewport.y + viewport.height - 24,
  );
  /*
   * THE VISIBLE PART, AND THE TARGET MUST BE THE TARGET. A table wider than 390 put the naive
   * centre off screen; the finger then landed on an overlay and the miss looked like the gesture's
   * fault. The point is kept inside 4..386 and the element under it is checked before counting.
   */
  const left = Math.max(box.x, viewport.x + 4, 4);
  const right = Math.min(
    box.x + box.width,
    viewport.x + viewport.width - 4,
    386,
  );
  const point = {
    x: left + (right - left) * x,
    y: top + (bottom - top) * 0.5,
  };
  const hit = await page.evaluate(
    ({ px, py, sel }) => {
      const target = document.elementFromPoint(px, py);
      if (!target) return "none";
      const expected = document.querySelector(sel);
      if (expected && (target === expected || expected.contains(target)))
        return "ok";
      return `${target.tagName}.${(target as HTMLElement).className}`;
    },
    { px: point.x, py: point.y, sel: selector },
  );
  if (hit !== "ok") throw new Error(`target covered at ${selector}: ${hit}`);
  return point;
}

/**
 * WHAT THE ROW SAW (#487). A page-level recorder keeps the last gesture: the real target, its
 * chain, the containers that can scroll sideways and where they were, every move's dx/dy and
 * whether the hook stopped the browser, the decision the row exposes, and any cancel. The table
 * prints it for every failed attempt, so a red cell has a cause instead of a guess.
 */
async function installGestureProbe(page: Page) {
  await page.evaluate(() => {
    type Move = {
      dx: number;
      dy: number;
      prevented: boolean;
      decision: string;
      t: number;
    };
    type Log = {
      start: {
        target: string;
        chain: string[];
        row: string | null;
        scrollLefts: string[];
        scrollTop: number;
        x: number;
        y: number;
      } | null;
      moves: Move[];
      cancel: { dx: number; dy: number; t: number; decision: string } | null;
      end: { dx: number; dy: number; t: number; decision: string } | null;
    };
    const store = window as unknown as {
      __487?: { last: Log | null; reset: () => void };
    };
    const describe = (node: Element | null): string => {
      if (!node) return "?";
      const element = node as HTMLElement;
      const tag = element.tagName?.toLowerCase() ?? "?";
      const slot = element.getAttribute?.("data-slot");
      const role = element.getAttribute?.("role");
      const cls =
        typeof element.className === "string"
          ? element.className.trim().split(/\s+/).slice(0, 2).join(".")
          : "";
      return `${tag}${slot ? `[${slot}]` : ""}${role ? `[${role}]` : ""}${cls ? `.${cls}` : ""}`;
    };
    const touchOf = (event: TouchEvent) =>
      event.touches[0] ?? event.changedTouches[0] ?? null;
    const rowOf = (event: Event) =>
      (event.target as Element | null)?.closest?.("[data-swipe-message]") ??
      null;
    const scrollLefts = (from: Element | null, row: Element | null) => {
      const found: string[] = [];
      for (let node = from; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (
          /(auto|scroll)/.test(style.overflowX) &&
          node.scrollWidth > node.clientWidth + 1
        )
          found.push(`${describe(node)}=${node.scrollLeft}`);
        if (node === row) break;
      }
      return found;
    };
    let startedAt = 0;
    store.__487 = { last: null, reset: () => (store.__487!.last = null) };
    const blank = (): Log => ({
      start: null,
      moves: [],
      cancel: null,
      end: null,
    });
    document.addEventListener(
      "touchstart",
      (event) => {
        const touch = touchOf(event as TouchEvent);
        if (!touch) return;
        const row = rowOf(event);
        startedAt = performance.now();
        const chain: string[] = [];
        for (
          let node = event.target as Element | null;
          node && chain.length < 8;
          node = node.parentElement
        ) {
          chain.push(describe(node));
          if (node === row) break;
        }
        const scroller = document.querySelector(
          '[data-slot="message-scroller-viewport"]',
        ) as HTMLElement | null;
        store.__487!.last = {
          ...blank(),
          start: {
            target: describe(event.target as Element | null),
            chain,
            row: row?.getAttribute("data-swipe-message") ?? null,
            scrollLefts: scrollLefts(event.target as Element | null, row),
            scrollTop: scroller?.scrollTop ?? 0,
            x: touch.clientX,
            y: touch.clientY,
          },
        };
      },
      { capture: true, passive: true },
    );
    document.addEventListener(
      "touchmove",
      (event) => {
        const log = store.__487?.last;
        const start = log?.start;
        const touch = touchOf(event as TouchEvent);
        if (!log || !start || !touch) return;
        const row = rowOf(event);
        log.moves.push({
          dx: Math.round(touch.clientX - start.x),
          dy: Math.round(touch.clientY - start.y),
          prevented: event.defaultPrevented,
          decision: (row as HTMLElement | null)?.dataset.decision ?? "",
          t: Math.round(performance.now() - startedAt),
        });
      },
      { capture: false, passive: true },
    );
    for (const type of ["touchcancel", "touchend"] as const) {
      document.addEventListener(
        type,
        (event) => {
          const log = store.__487?.last;
          const start = log?.start;
          const touch = touchOf(event as TouchEvent);
          if (!log || !start || !touch) return;
          const row = rowOf(event);
          const entry = {
            dx: Math.round(touch.clientX - start.x),
            dy: Math.round(touch.clientY - start.y),
            t: Math.round(performance.now() - startedAt),
            decision: (row as HTMLElement | null)?.dataset.decision ?? "",
          };
          if (type === "touchcancel") log.cancel = entry;
          else log.end = entry;
        },
        { capture: true, passive: true },
      );
    }
  });
}

type GestureLog = {
  start: {
    target: string;
    chain: string[];
    row: string | null;
    scrollLefts: string[];
    scrollTop: number;
    x: number;
    y: number;
  } | null;
  moves: Array<{
    dx: number;
    dy: number;
    prevented: boolean;
    decision: string;
    t: number;
  }>;
  cancel: { dx: number; dy: number; t: number; decision: string } | null;
  end: { dx: number; dy: number; t: number; decision: string } | null;
};

async function resetGestureProbe(page: Page) {
  await page.evaluate(() =>
    (window as unknown as { __487?: { reset: () => void } }).__487?.reset(),
  );
}

async function readGestureProbe(page: Page): Promise<GestureLog | null> {
  return page.evaluate(
    () =>
      (window as unknown as { __487?: { last: GestureLog | null } }).__487
        ?.last ?? null,
  );
}

/** Every container inside the row that can scroll sideways, back at zero. */
async function resetSideways(page: Page, rowId: string) {
  await page.evaluate((id) => {
    const row = document.querySelector(`[data-swipe-message="${id}"]`);
    if (!row) return;
    for (const node of [row, ...row.querySelectorAll("*")]) {
      const element = node as HTMLElement;
      const style = getComputedStyle(element);
      if (
        /(auto|scroll)/.test(style.overflowX) &&
        element.scrollWidth > element.clientWidth + 1
      )
        element.scrollLeft = 0;
    }
    const scroller = document.querySelector(
      '[data-slot="message-scroller-viewport"]',
    ) as HTMLElement | null;
    if (scroller) scroller.scrollLeft = 0;
  }, rowId);
}

/** The cause of a failed pull or hold, in one word, from what the row actually saw. */
function gestureCause(
  log: GestureLog | null,
  state: {
    quoted: boolean;
    menu: boolean;
    scrollMoved: boolean;
    sidewaysBefore: boolean;
  },
): string {
  if (!log?.start) return "sem-touchstart";
  if (!log.start.row) return "fora-da-linha";
  if (state.menu) return "menu";
  if (state.quoted) return "ok";
  const maxDx = Math.max(0, ...log.moves.map((move) => move.dx));
  const maxDy = Math.max(0, ...log.moves.map((move) => Math.abs(move.dy)));
  const decision =
    log.cancel?.decision ||
    log.end?.decision ||
    log.moves[log.moves.length - 1]?.decision ||
    "";
  if (log.cancel) return `cancelado@${log.cancel.dx}px`;
  if (state.sidewaysBefore || decision === "sideways")
    return "scroller-lateral";
  if (decision === "vertical") return "vertical";
  if (decision === "refused") return "controle";
  if (maxDx < 8) return `curto:${maxDx}px`;
  if (log.moves.some((move) => move.dx >= 8 && move.dx >= Math.abs(move.dy)))
    return state.scrollMoved ? "rolou" : `sem-resposta:dx${maxDx}`;
  return `vertical:dy${maxDy}`;
}

async function scrollerTop(page: Page): Promise<number> {
  return page
    .locator('[data-slot="message-scroller-viewport"]')
    .evaluate((element) => element.scrollTop);
}

/** The reply box or the menu a previous attempt left open, closed before the next one. */
async function clearGestureState(page: Page) {
  if ((await page.locator('[data-slot="dialog-content"]').count()) > 0) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(420);
  }
  const cancel = page.getByRole("button", {
    name: /Cancelar resposta|Cancel reply/,
  });
  if ((await cancel.count()) > 0) {
    await cancel
      .first()
      .click()
      .catch(() => undefined);
    await page.waitForTimeout(240);
  }
}

/** The touch menu, dismissed by the phone's path (tap outside) if Escape did not take it. */
async function dismissMenu(page: Page, cdp: Cdp) {
  const menu = page.locator('[data-slot="dialog-content"]');
  if ((await menu.count()) === 0) return;
  await page.keyboard.press("Escape");
  await page.waitForTimeout(320);
  if ((await menu.count()) === 0) return;
  await touchStart(cdp, 20, 100);
  await touchEnd(cdp);
  await page.waitForTimeout(450);
}

type PullAttempt = {
  quoted: boolean;
  menu: boolean;
  moved: boolean;
  sidewaysBefore: boolean;
  log: GestureLog | null;
  timing: Awaited<ReturnType<typeof playFinger>>;
  cause: string;
};

/** One pull with the probe armed, the sideways scrollers at zero and the cause computed. */
async function pullOnce(
  page: Page,
  cdp: Cdp,
  seed: number,
  start: { x: number; y: number },
  rowId: string,
): Promise<PullAttempt> {
  await resetSideways(page, rowId);
  await resetGestureProbe(page);
  const before = await scrollerTop(page);
  const timing = await playFinger(cdp, finger("pull", seed, start));
  await page.waitForTimeout(300);
  const quoted = (await page.getByTestId("composer-reply").count()) > 0;
  const menu = (await page.locator('[data-slot="dialog-content"]').count()) > 0;
  const log = await readGestureProbe(page);
  const moved = (await scrollerTop(page)) !== before;
  const sidewaysBefore = (log?.start?.scrollLefts ?? []).some(
    (entry) => !entry.endsWith("=0"),
  );
  return {
    quoted,
    menu,
    moved,
    sidewaysBefore,
    log,
    timing,
    cause: gestureCause(log, {
      quoted,
      menu,
      scrollMoved: moved,
      sidewaysBefore,
    }),
  };
}

/**
 * A pull that is counted only when the machine kept up. A late CDP path is repeated (up to twice)
 * and reported, never counted for or against the gesture.
 */
async function countedPull(
  page: Page,
  cdp: Cdp,
  seed: number,
  start: () => Promise<{ x: number; y: number }>,
  rowId: string,
): Promise<PullAttempt & { machines: number }> {
  let machines = 0;
  for (let tries = 0; tries < 3; tries += 1) {
    const attempt = await pullOnce(page, cdp, seed, await start(), rowId);
    if (!attempt.timing.machine || tries === 2) {
      if (attempt.quoted || attempt.menu) await clearGestureState(page);
      return { ...attempt, machines };
    }
    machines += 1;
    await clearGestureState(page);
  }
  throw new Error("unreachable");
}

/** A hold with the probe armed, counted the same way. */
async function holdOnce(
  page: Page,
  cdp: Cdp,
  seed: number,
  start: { x: number; y: number },
  rowId: string,
): Promise<{
  menu: boolean;
  quoted: boolean;
  log: GestureLog | null;
  machines: number;
  timing: Awaited<ReturnType<typeof playFinger>>;
  cause: string;
}> {
  let machines = 0;
  for (let tries = 0; tries < 3; tries += 1) {
    await resetSideways(page, rowId);
    await resetGestureProbe(page);
    const timing = await playFinger(cdp, finger("hold", seed, start));
    await page.waitForTimeout(560);
    const menu =
      (await page.locator('[data-slot="dialog-content"]').count()) > 0;
    const quoted = (await page.getByTestId("composer-reply").count()) > 0;
    const log = await readGestureProbe(page);
    if (timing.machine && tries < 2 && !menu) {
      machines += 1;
      await clearGestureState(page);
      continue;
    }
    const cause = menu
      ? "ok"
      : gestureCause(log, {
          quoted,
          menu,
          scrollMoved: false,
          sidewaysBefore: (log?.start?.scrollLefts ?? []).some(
            (entry) => !entry.endsWith("=0"),
          ),
        });
    if (menu) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(520);
    } else if (quoted) {
      await clearGestureState(page);
    }
    return { menu, quoted, log, machines, timing, cause };
  }
  throw new Error("unreachable");
}

test("tabela dos dedos: 60 puxões, 60 rolagens e 20 toques longos", async () => {
  const context = await iphone();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  await page.route("https://example.com/painel.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: readFileSync(join(import.meta.dir, "../fixtures/painel-487.png")),
    }),
  );
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(1_200);

  const targets = [
    {
      name: "texto",
      selector: '[data-swipe-message="msg-487-bot-short"] p',
      x: 0.5,
      row: "msg-487-bot-short",
    },
    {
      name: "código",
      selector: '[data-swipe-message="msg-487-bot-long"] pre',
      x: 0.5,
      row: "msg-487-bot-long",
    },
    {
      name: "tabela",
      selector: '[data-swipe-message="msg-487-bot-long"] table',
      x: 0.5,
      row: "msg-487-bot-long",
    },
    {
      name: "imagem",
      selector: '[data-swipe-message="msg-487-bot-media"] img',
      x: 0.5,
      row: "msg-487-bot-media",
    },
    {
      name: "link",
      selector: '[data-swipe-message="msg-487-bot-media"] a',
      x: 0.5,
      row: "msg-487-bot-media",
    },
    {
      name: "lateral",
      selector: '[data-swipe-message="msg-487-bot-short"]',
      x: 0.6,
      row: "msg-487-bot-short",
    },
  ] as const;

  const probe = await page.evaluate(() => {
    const row = document.querySelector(
      '[data-swipe-message="msg-487-bot-short"]',
    );
    const scroller = document.querySelector(
      '[data-slot="message-scroller-viewport"]',
    );
    const box = row?.getBoundingClientRect();
    const target = box
      ? document.elementFromPoint(box.x + 80, box.y + box.height / 2)
      : null;
    return {
      row: row ? getComputedStyle(row).touchAction : "no-row",
      scroller: scroller
        ? getComputedStyle(scroller).touchAction
        : "no-scroller",
      target: target
        ? `${target.tagName}.${(target as HTMLElement).className}`
        : "no-target",
      targetTouch: target ? getComputedStyle(target).touchAction : "no-target",
    };
  });
  console.log("TOUCH-ACTION-487", JSON.stringify(probe));

  const pullSeeds = pixelSeeds("pull", 60);
  const scrollSeeds = pixelSeeds("scroll", 60);
  const holdSeeds = pixelSeeds("hold", 24);
  const results = Object.fromEntries(
    targets.map((target) => [
      target.name,
      {
        pull: 0,
        pullDone: 0,
        scroll: 0,
        scrollDone: 0,
        moved: 0,
        hold: 0,
        holdDone: 0,
      },
    ]),
  ) as Record<
    (typeof targets)[number]["name"],
    {
      pull: number;
      pullDone: number;
      scroll: number;
      scrollDone: number;
      moved: number;
      hold: number;
      holdDone: number;
    }
  >;

  await installGestureProbe(page);
  const reply = page.getByTestId("composer-reply");
  const scroller = page.locator('[data-slot="message-scroller-viewport"]');

  let pullIndex = 0;
  let scrollIndex = 0;
  let holdIndex = 0;
  let machines = 0;
  const failures: Array<Record<string, unknown>> = [];
  for (const target of targets) {
    const result = results[target.name];
    for (let index = 0; index < 10; index += 1) {
      const seed = pullSeeds[pullIndex++]!;
      /*
       * EVERY PULL STARTS WITH THE CODE AND THE TABLE AT scrollLeft 0. A previous sideways drag
       * left the scroller moved, and at scrollLeft > 0 that container keeps a rightwards drag —
       * correct for the gesture, wrong as a pull test. The scrolled case is proved on its own
       * below, and the causes claim reports when the reset was not enough.
       */
      const pulled = await countedPull(
        page,
        cdp,
        seed,
        () =>
          target.name === "lateral"
            ? emptyPoint(page, target.row)
            : pointIn(page, target.selector, target.x),
        target.row,
      );
      machines += pulled.machines;
      result.pull += pulled.quoted ? 1 : 0;
      result.pullDone += 1;
      if (!pulled.quoted)
        failures.push({
          kind: "pull",
          target: target.name,
          seed,
          cause: pulled.cause,
          touch: pulled.log?.start ?? null,
          cancel: pulled.log?.cancel ?? null,
          end: pulled.log?.end ?? null,
          moves: pulled.log?.moves ?? [],
          timing: pulled.timing,
        });

      const scrollSeed = scrollSeeds[scrollIndex++]!;
      const scrollStart = await pointIn(page, target.selector, target.x);
      await resetGestureProbe(page);
      const before = await scroller.evaluate((element) => element.scrollTop);
      const scrollTiming = await playFinger(
        cdp,
        await scrollThatMoves(page, scrollSeed, scrollStart),
      );
      await page.waitForTimeout(460);
      const after = await scroller.evaluate((element) => element.scrollTop);
      const scrollQuoted = (await reply.count()) > 0;
      result.scroll += scrollQuoted ? 1 : 0;
      result.moved += after !== before ? 1 : 0;
      result.scrollDone += 1;
      if (scrollQuoted || after === before)
        failures.push({
          kind: scrollQuoted ? "scroll-quote" : "scroll-still",
          target: target.name,
          seed: scrollSeed,
          before,
          after,
          touch: await readGestureProbe(page),
          timing: scrollTiming,
        });
      if (scrollQuoted) await clearGestureState(page);
    }
    for (let index = 0; index < 4; index += 1) {
      const seed = holdSeeds[holdIndex++]!;
      const held = await holdOnce(
        page,
        cdp,
        seed,
        await pointIn(page, target.selector, target.x),
        target.row,
      );
      machines += held.machines;
      result.hold += held.menu ? 1 : 0;
      result.holdDone += 1;
      if (!held.menu)
        failures.push({
          kind: "hold",
          target: target.name,
          seed,
          cause: held.cause,
          touch: held.log?.start ?? null,
          cancel: held.log?.cancel ?? null,
          end: held.log?.end ?? null,
          moves: held.log?.moves ?? [],
          timing: held.timing,
        });
    }
  }

  console.log("TABELA-487", JSON.stringify(results));
  console.log(
    "MAQUINA-487",
    JSON.stringify({ machines, failures: failures.length }),
  );
  for (const failure of failures)
    console.log("FALHA-487", JSON.stringify(failure));
  const pulls = Object.values(results).reduce((sum, row) => sum + row.pull, 0);
  const scrolls = Object.values(results).reduce(
    (sum, row) => sum + row.scroll,
    0,
  );
  const moved = Object.values(results).reduce((sum, row) => sum + row.moved, 0);
  const holds = Object.values(results).reduce((sum, row) => sum + row.hold, 0);
  expect(pulls).toBeGreaterThanOrEqual(58);
  expect(scrolls).toBe(0);
  expect(moved).toBe(60);
  expect(holds).toBeGreaterThanOrEqual(20);
  await context.close();
}, 900_000);

/**
 * A code block that ALREADY scrolls sideways keeps the touch (#487, Atlas).
 *
 * At scrollLeft 0 the rightwards drag is the message's and quotes; at scrollLeft > 0 the same drag
 * belongs to the code, which scrolls back, and no quote appears. The two halves are the proof.
 */
test("código já rolado para o lado rola e não puxa", async () => {
  const context = await iphone();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(800);
  await installGestureProbe(page);
  const found = await page.evaluate(() => {
    const row = document.querySelector(
      '[data-swipe-message="msg-487-bot-long"]',
    );
    if (!row) return false;
    const pre = row.querySelector("pre");
    for (
      let node: Element | null = pre;
      node && node !== row;
      node = node.parentElement
    ) {
      const element = node as HTMLElement;
      const style = getComputedStyle(element);
      if (
        /(auto|scroll)/.test(style.overflowX) &&
        element.scrollWidth > element.clientWidth + 1
      ) {
        element.setAttribute("data-487-probe", "scroll");
        return true;
      }
    }
    return false;
  });
  expect(found).toBe(true);
  const sideways = await page.evaluate(() => {
    const element = document.querySelector(
      '[data-487-probe="scroll"]',
    ) as HTMLElement | null;
    if (!element) return null;
    element.scrollLeft = element.scrollWidth - element.clientWidth;
    return { left: element.scrollLeft };
  });
  expect((sideways?.left ?? 0) > 0).toBe(true);

  await installGestureProbe(page);
  const start = await pointIn(page, '[data-487-probe="scroll"]', 0.5);
  await resetGestureProbe(page);
  await drag(
    cdp,
    { x: Math.max(20, start.x - 35), y: start.y },
    { x: Math.min(370, start.x + 35), y: start.y },
    8,
  );
  await touchEnd(cdp);
  await page.waitForTimeout(420);
  console.log("ROLADO-1-487", JSON.stringify(await readGestureProbe(page)));
  const afterScroll = await page.evaluate(() => {
    const element = document.querySelector(
      '[data-487-probe="scroll"]',
    ) as HTMLElement | null;
    return element?.scrollLeft ?? -1;
  });
  const quotedWhileScrolled =
    (await page.getByTestId("composer-reply").count()) > 0;
  console.log(
    "ROLADO-487",
    JSON.stringify({
      before: sideways?.left,
      after: afterScroll,
      quoted: quotedWhileScrolled,
    }),
  );
  expect(afterScroll).toBeLessThan(sideways?.left ?? 0);
  expect(quotedWhileScrolled).toBe(false);

  /*
   * THE SAME DRAG AT scrollLeft 0 IS THE MESSAGE'S (#487). A fresh page, because the native fling
   * and the first scroller's state must not decide the second half: at zero the pre belongs to the
   * pull, and the pull has to quote.
   */
  await context.close();
  const second = await iphone();
  const secondPage = await second.newPage();
  const secondCdp = await second.newCDPSession(secondPage);
  await secondPage.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await secondPage
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(secondPage);
  await secondPage.waitForTimeout(900);
  const secondFound = await secondPage.evaluate(() => {
    const row = document.querySelector(
      '[data-swipe-message="msg-487-bot-long"]',
    );
    if (!row) return false;
    const pre = row.querySelector("pre");
    for (
      let node: Element | null = pre;
      node && node !== row;
      node = node.parentElement
    ) {
      const element = node as HTMLElement;
      const style = getComputedStyle(element);
      if (
        /(auto|scroll)/.test(style.overflowX) &&
        element.scrollWidth > element.clientWidth + 1
      ) {
        element.setAttribute("data-487-probe", "scroll");
        return true;
      }
    }
    return false;
  });
  expect(secondFound).toBe(true);
  const secondLeft = await secondPage.evaluate(
    () =>
      (
        document.querySelector(
          '[data-487-probe="scroll"]',
        ) as HTMLElement | null
      )?.scrollLeft ?? -1,
  );
  expect(secondLeft).toBe(0);
  const secondStart = await pointIn(
    secondPage,
    '[data-487-probe="scroll"]',
    0.5,
  );
  await installGestureProbe(secondPage);
  await resetGestureProbe(secondPage);
  await drag(
    secondCdp,
    { x: Math.max(20, secondStart.x - 35), y: secondStart.y },
    { x: Math.min(370, secondStart.x + 35), y: secondStart.y },
    8,
  );
  await touchEnd(secondCdp);
  await secondPage.waitForTimeout(500);
  console.log(
    "ROLADO-2-487",
    JSON.stringify(await readGestureProbe(secondPage)),
  );
  expect(await secondPage.getByTestId("composer-reply").count()).toBe(1);
  await clearGestureState(secondPage);
  await second.close();
}, 300_000);

/**
 * #487 + #481: a reaction from the phone menu is the same reaction as the desktop's.
 *
 * Only the LAST answer may continue a turn, and only 👍/✅; an older message or the person's own
 * message stays a remark. The grid's ✅ and a slide from the finger to the emoji go through the
 * same path. The menu closes on the reaction, so each case opens it again.
 */
test("reagir pela última resposta continua uma vez; antiga e própria não", async () => {
  const context = await iphone();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(1_200);
  const menu = () => page.locator('[data-slot="dialog-content"]');
  const reaction = (emoji: string) =>
    menu().getByRole("button", { name: new RegExp(emoji) });

  // The grid behind "+": ✅ on the LAST answer continues exactly one turn. The earlier tests in
  // this file may have sent a message, so the last row is read now, not from the seed.
  const lastId = await page
    .locator("[data-swipe-message]")
    .last()
    .getAttribute("data-swipe-message");
  if (!lastId) throw new Error("no last message");
  const beforeGrid = (await requests()).length;
  await holdMessage(page, cdp, lastId);
  await menu().waitFor();
  await menu()
    .getByRole("button", { name: /Mais reações|More reactions/ })
    .click();
  await reaction("✅").click();
  await until(
    "the ✅ turn",
    requests,
    (all) => all.length > beforeGrid,
    20_000,
  );
  await settle(page);
  /*
   * THE GRID CLOSES ON THE PICK (#487). A hold started during its 140ms exit lands on the scrim
   * and never reaches the row; the slide waits for the menu to be gone.
   */
  await menu().waitFor({ state: "hidden" });
  await page.waitForTimeout(320);
  expect((await requests()).length).toBe(beforeGrid + 1);

  /*
   * THE TRANSCRIPT, AFTER THE TURN (#487). Under a loaded run the channel view can unmount while
   * the ✅ turn lands; the reload puts the same conversation back before the slide.
   */
  if (
    (await page.locator('[data-slot="message-scroller-viewport"]').count()) ===
    0
  ) {
    console.log(
      "RECARGA-487",
      "o transcript sumiu depois do turno; recarregando",
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await page
      .getByText("De nada. O relatório está pronto.")
      .waitFor({ timeout: 90_000 })
      .catch(() => undefined);
    await warmTranscript(page);
    await page.waitForTimeout(900);
  }
  // The last answer IS the one the turn just added: read it again, not the one from before ✅.
  const slideId = await page
    .locator("[data-swipe-message]")
    .last()
    .getAttribute("data-swipe-message");
  if (!slideId) throw new Error("no answer after the ✅ turn");
  const beforeSlide = (await requests()).length;
  /*
   * THE SHEET IS TAPPED, NOT SLID TO (#487 folha). The old menu accepted a finger dragged from the
   * message to the emoji; the sheet covers the bottom, so the reaction is a tap on its button.
   */
  await holdMessage(page, cdp, slideId);
  await menu().waitFor();
  await reaction("👍").click();
  await until(
    "the slide turn",
    requests,
    (all) => all.length > beforeSlide,
    20_000,
  );
  await settle(page);
  expect((await requests()).length).toBe(beforeSlide + 1);

  // An older answer and the person's own message stay remarks.
  const beforeOld = (await requests()).length;
  await holdMessage(page, cdp, "msg-487-bot-short");
  await reaction("👍").click();
  await page.waitForTimeout(1_500);
  expect((await requests()).length).toBe(beforeOld);

  await holdMessage(page, cdp, "msg-487-user-4");
  await reaction("👍").click();
  await page.waitForTimeout(1_500);
  expect((await requests()).length).toBe(beforeOld);

  // While the Bot is working, the menu still opens and the reaction is only a reaction.
  const beforeBusy = (await requests()).length;
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.fill("Demore 12 segundos");
  await page.keyboard.press("Enter");
  await page.locator('[data-slot="work-lines"]').waitFor({ timeout: 30_000 });
  await holdMessage(page, cdp, "msg-487-bot-short");
  await reaction("👍").click();
  await page.waitForTimeout(1_500);
  expect((await requests()).length).toBe(beforeBusy + 1);
  const stop = page.getByRole("button", {
    name: /Parar o agente|Stop the agent/,
  });
  if (await stop.isVisible().catch(() => false)) await stop.click();
  await page
    .locator('[data-slot="work-lines"]')
    .waitFor({ state: "hidden", timeout: 30_000 })
    .catch(() => undefined);

  // The group: no turn from a reaction, and no "Mark unread" in its menu.
  await page.goto(`${BASE}/channel/${groupChannelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("Eu revisei a introdução. Está pronta.")
    .waitFor({ timeout: 90_000 });
  await page.waitForTimeout(800);
  const beforeGroup = (await requests()).length;
  await holdMessage(page, cdp, "msg-487-group-bot-2");
  await menu().waitFor();
  expect(
    await menu()
      .getByRole("button", { name: /Marcar como não lido/ })
      .count(),
  ).toBe(0);
  await reaction("👍").click();
  await page.waitForTimeout(1_500);
  expect((await requests()).length).toBe(beforeGroup);

  await context.close();
}, 300_000);

/**
 * #487 addition: a hold anywhere on the message opens the menu, and a slow scroll that starts still
 * never does.
 *
 * 40 holds, five on each kind of content — text, the empty side of the row, code, table, image,
 * link, an attachment tile and already-selected text — must all open the menu. 40 slow scrolls
 * (200ms still, then up to 35° from vertical) must move the transcript and open nothing.
 */
/**
 * AN OLDER SERVER AND A NEWER EMOJI (#487, Atlas): the grid offers the app's 18, but a server from
 * before one of them answers 400. The press must say it failed and leave no chip, not draw an
 * optimistic one that vanishes on the next poll.
 */
test("servidor antigo recusa a reação nova: aviso e nenhum chip", async () => {
  const context = await iphone();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(900);
  await page.route("**/api/threads/**/reactions*", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "unknown reaction" }),
    }),
  );
  const menu = page.locator('[data-slot="dialog-content"]');
  const chip = (emoji: string) =>
    page
      .locator('[data-swipe-message="msg-487-bot-end"]')
      .getByRole("button", { name: new RegExp(emoji) });
  const before = await chip("🚀").count();
  await holdMessage(page, cdp, "msg-487-bot-end");
  await menu.waitFor();
  await menu
    .getByRole("button", { name: /Mais reações|More reactions/ })
    .click();
  await menu.getByRole("button", { name: /🚀/ }).click();
  await page
    .getByText(/Couldn't save that reaction|Não deu para guardar essa reação/)
    .waitFor({ timeout: 8_000 });
  await page.waitForTimeout(700);
  expect(await chip("🚀").count()).toBe(before);
  console.log("REACAO-ANTIGA-487", "aviso e nenhum chip");
  await context.close();
}, 300_000);

test("segurar em qualquer ponto: 40 menus; 40 rolagens lentas: nenhum", async () => {
  const context = await iphone();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  await page.route("https://example.com/painel.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: readFileSync(join(import.meta.dir, "../fixtures/painel-487.png")),
    }),
  );
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(1_200);

  const targets = [
    {
      name: "texto",
      selector: '[data-swipe-message="msg-487-bot-short"] p',
      x: 0.5,
    },
    {
      name: "vazio",
      selector: '[data-swipe-message="msg-487-bot-short"]',
      x: 0.92,
    },
    {
      name: "código",
      selector: '[data-swipe-message="msg-487-bot-long"] pre',
      x: 0.5,
    },
    {
      name: "tabela",
      selector: '[data-swipe-message="msg-487-bot-long"] table',
      x: 0.5,
    },
    {
      name: "imagem",
      selector: '[data-swipe-message="msg-487-bot-media"] img',
      x: 0.5,
    },
    {
      name: "link",
      selector: '[data-swipe-message="msg-487-bot-media"] a',
      x: 0.5,
    },
    {
      name: "anexo",
      selector: '[data-swipe-message="msg-487-user-attach"] li',
      x: 0.5,
    },
    {
      name: "selecionado",
      selector: '[data-swipe-message="msg-487-bot-short"] p',
      x: 0.5,
      select: true,
    },
  ] as const;
  const menu = page.locator('[data-slot="dialog-content"]');
  const scroller = page.locator('[data-slot="message-scroller-viewport"]');
  const holdSeeds = pixelSeeds("hold", 40);
  const scrollSeeds = pixelSeeds("scroll", 40);
  let holdIndex = 0;
  let scrollIndex = 0;
  let menus = 0;
  let scrollMenus = 0;
  let moved = 0;

  for (const target of targets) {
    for (let index = 0; index < 5; index += 1) {
      if ("select" in target && target.select) {
        await page.evaluate(() => {
          const bubble = document.querySelector(
            '[data-swipe-message="msg-487-bot-short"] [data-slot="bubble-content"]',
          );
          if (!bubble) return;
          const range = document.createRange();
          range.selectNodeContents(bubble);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        });
      }
      const start = await pointIn(page, target.selector, target.x);
      await playFinger(cdp, finger("hold", holdSeeds[holdIndex++]!, start));
      const opened = await menu
        .waitFor({ timeout: 1_200 })
        .then(() => true)
        .catch(() => false);
      if (opened) {
        menus += 1;
        await page.keyboard.press("Escape");
        await page.waitForTimeout(220);
      }
    }
    for (let index = 0; index < 5; index += 1) {
      const start = await pointIn(page, target.selector, target.x);
      const before = await scroller.evaluate((element) => element.scrollTop);
      await playFinger(
        cdp,
        await scrollThatMoves(page, scrollSeeds[scrollIndex++]!, start),
      );
      await page.waitForTimeout(260);
      const after = await scroller.evaluate((element) => element.scrollTop);
      if (after !== before) moved += 1;
      if ((await menu.count()) > 0) {
        scrollMenus += 1;
        await page.keyboard.press("Escape");
        await page.waitForTimeout(220);
      }
    }
  }
  console.log(
    "ADICAO-487",
    JSON.stringify({ menus, moved, scrollMenus, holds: 40, scrolls: 40 }),
  );
  expect(menus).toBe(40);
  expect(scrollMenus).toBe(0);
  expect(moved).toBe(40);
  await context.close();
}, 600_000);

/**
 * WebKit: the same hook, with synthetic TouchEvents (Playwright's WebKit has no CDP).
 *
 * The fingers are the same shape as the Chromium table: a slow rightwards pull and a hold. The
 * point here is the event path — `touchstart`/`touchmove`/`touchend` on the row, `preventDefault`
 * after the decision, the pull replying and the hold opening the menu — not the pixel timing.
 */
test("WebKit: TouchEvent sintético puxa e segura no mesmo hook", async () => {
  const web = await webkit.launch();
  const context = await web.newContext({
    baseURL: BASE,
    hasTouch: true,
    isMobile: true,
    locale: "pt-BR",
    storageState: adminState,
    userAgent: IPHONE,
    viewport: { height: 844, width: 390 },
  });
  context.setDefaultNavigationTimeout(90_000);
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      get: () => undefined,
    });
    Object.defineProperty(navigator, "standalone", {
      configurable: true,
      get: () => true,
    });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("PAGE-ERROR-487", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("PAGE-CONSOLE-487", message.text());
  });
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await warmTranscript(page);
  await page.waitForTimeout(1_000);
  const pull = await page.evaluate(
    async ({ id }) => {
      const row = document.querySelector(`[data-swipe-message="${id}"]`);
      if (!row) return "no-row";
      const rect = row.getBoundingClientRect();
      const start = { x: rect.x + 40, y: rect.y + rect.height / 2 };
      /*
       * WEBKIT HAS NO `new Touch` (#487). Its TouchEvent constructor exists, but the Touch
       * constructor is absent ("Illegal constructor"), and `TouchList` cannot be built. The event
       * is a real TouchEvent whose `touches`/`changedTouches` are own properties holding plain
       * points; the hook reads only those fields, so it walks the same touch listener path.
       */
      const fire = (type: string, x: number, y: number, active: boolean) => {
        const point = {
          identifier: 1,
          target: row,
          clientX: x,
          clientY: y,
          pageX: x,
          pageY: y,
          screenX: x,
          screenY: y,
        };
        const event = new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(event, "touches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "targetTouches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "changedTouches", { value: [point] });
        row.dispatchEvent(event);
      };
      fire("touchstart", start.x, start.y, true);
      for (let step = 1; step <= 12; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 18));
        fire("touchmove", start.x + step * 8, start.y + step * 0.4, true);
      }
      fire("touchend", start.x + 96, start.y + 4.8, false);
      return "ok";
    },
    { id: "msg-487-bot-short" },
  );
  expect(pull).toBe("ok");
  await page.getByTestId("composer-reply").waitFor({ timeout: 5_000 });
  await page
    .getByRole("button", { name: /Cancelar resposta|Cancel reply/ })
    .click();
  await page.waitForTimeout(250);

  const held = await page.evaluate(
    async ({ id }) => {
      const row = document.querySelector(`[data-swipe-message="${id}"]`);
      if (!row) return "no-row";
      const rect = row.getBoundingClientRect();
      const x = rect.x + 60;
      const y = rect.y + rect.height / 2;
      const point = {
        identifier: 2,
        target: row,
        clientX: x,
        clientY: y,
        pageX: x,
        pageY: y,
        screenX: x,
        screenY: y,
      };
      const fire = (type: string, active: boolean) => {
        const event = new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(event, "touches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "targetTouches", {
          value: active ? [point] : [],
        });
        Object.defineProperty(event, "changedTouches", { value: [point] });
        row.dispatchEvent(event);
      };
      fire("touchstart", true);
      await new Promise((resolve) => setTimeout(resolve, 620));
      fire("touchend", false);
      return "ok";
    },
    { id: "msg-487-bot-short" },
  );
  expect(held).toBe("ok");
  await page
    .locator('[data-slot="dialog-content"]')
    .waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await context.close();
  await web.close();
}, 300_000);

/** The empty band beside a short bubble, inside the screen with room for the 70–125px pull. */
async function emptyPoint(page: Page, messageId: string) {
  const row = page.locator(`[data-swipe-message="${messageId}"]`).first();
  await row.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(140);
  const box = await row.boundingBox();
  const bubble = await row
    .locator('[data-slot="bubble-content"]')
    .first()
    .boundingBox();
  const viewport = await page
    .locator('[data-slot="message-scroller-viewport"]')
    .boundingBox();
  if (!box || !viewport) throw new Error("no empty box");
  const y = Math.max(
    viewport.y + 40,
    Math.min(viewport.y + viewport.height - 60, box.y + box.height / 2),
  );
  /*
   * THE EMPTY BAND BESIDE THE BUBBLE (#487, Atlas). The row is full width; the band starts past the
   * bubble's right edge, with room for a 70–125px pull inside 386. When the bubble fills the line,
   * there is no band and the point falls back to its edge — the cause log then says it was the
   * bubble, not the empty side.
   */
  const beyond = bubble ? bubble.x + bubble.width + 24 : box.x + box.width - 80;
  const x = Math.max(4, Math.min(390 - 140, beyond));
  return { x, y };
}

/** The 12-finger calibration before the full table: two pulls per target, every cause recorded. */
test("tabela pequena: 12 tentativas, 12/12, causas zeradas", async () => {
  const context = await iphone();
  const page = await context.newPage();
  await page.route("https://example.com/painel.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: readFileSync(join(import.meta.dir, "../fixtures/painel-487.png")),
    }),
  );
  const cdp = await context.newCDPSession(page);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByText("De nada. O relatório está pronto.")
    .waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1_000);
  await warmTranscript(page);
  const targets = [
    {
      name: "texto",
      selector: '[data-swipe-message="msg-487-bot-short"] p',
      x: 0.5,
      row: "msg-487-bot-short",
    },
    {
      name: "vazio",
      selector: '[data-swipe-message="msg-487-bot-short"]',
      x: 0.6,
      row: "msg-487-bot-short",
      empty: true,
    },
    {
      name: "código",
      selector: '[data-swipe-message="msg-487-bot-long"] pre',
      x: 0.5,
      row: "msg-487-bot-long",
    },
    {
      name: "tabela",
      selector: '[data-swipe-message="msg-487-bot-long"] table',
      x: 0.5,
      row: "msg-487-bot-long",
    },
    {
      name: "imagem",
      selector: '[data-swipe-message="msg-487-bot-media"] img',
      x: 0.5,
      row: "msg-487-bot-media",
    },
    {
      name: "link",
      selector: '[data-swipe-message="msg-487-bot-media"] a',
      x: 0.5,
      row: "msg-487-bot-media",
    },
  ] as const;
  await installGestureProbe(page);
  const seeds = pixelSeeds("pull", 12);
  const results: Array<{
    target: string;
    seed: number;
    quoted: boolean;
    menu: boolean;
    machines: number;
    cause: string;
    log: GestureLog | null;
  }> = [];
  let index = 0;
  for (const target of targets) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const seed = seeds[index++];
      if (seed === undefined) throw new Error("no seed");
      const start = () =>
        "empty" in target && target.empty
          ? emptyPoint(page, target.row)
          : pointIn(page, target.selector, target.x);
      const result = await countedPull(page, cdp, seed, start, target.row);
      results.push({
        target: `${target.name}#${attempt}`,
        seed,
        quoted: result.quoted,
        menu: result.menu,
        machines: result.machines,
        cause: result.cause,
        log: result.log,
      });
    }
  }
  console.log(
    "PEQUENA-487",
    JSON.stringify(
      results.map(({ log, ...row }) => ({
        ...row,
        alvo: log?.start?.target ?? null,
        cancela: log?.cancel ?? null,
        fim: log?.end ?? null,
        moves: log?.moves.length ?? 0,
      })),
    ),
  );
  for (const row of results.filter((item) => !item.quoted || item.menu))
    console.log("FALHA-487", JSON.stringify(row));
  expect(results.filter((row) => row.quoted)).toHaveLength(12);
  expect(results.filter((row) => row.menu)).toHaveLength(0);
  await context.close();
}, 300_000);

/**
 * #490: the server's per-message clock and the day separator, on the mounted conversation.
 *
 * The seeded transcript gives three local days in order: two days ago, yesterday and today. The
 * times are inserted in the server's sidecar, which is exactly what the history read returns; the
 * messages after `user-4` keep no row, so the capture also proves an old message gets no invented
 * time.
 */
test("hora e dia nas mensagens: 1440/390, claro/escuro, pt/en", async () => {
  const at = (daysAgo: number, hour: number, minute: number) => {
    const when = new Date();
    when.setDate(when.getDate() - daysAgo);
    when.setHours(hour, minute, 0, 0);
    return when.toISOString();
  };
  const rows: Array<[string, string]> = [
    ["msg-487-user-1", at(2, 17, 42)],
    ["msg-487-bot-1", at(2, 17, 43)],
    ["msg-487-user-2", at(1, 9, 15)],
    ["msg-487-bot-short", at(1, 9, 16)],
    ["msg-487-user-3", at(0, 8, 5)],
    ["msg-487-bot-long", at(0, 8, 6)],
    ["msg-487-user-4", at(0, 8, 7)],
  ];
  psql(
    `insert into thread_message_time (thread_id, message_id, at, source) values ${rows
      .map(
        ([id, when]) =>
          `('${threadId}', '${id}', '${when.replaceAll("'", "''")}'::timestamptz, 'test')`,
      )
      .join(",")}
     on conflict (thread_id, message_id) do update set at = excluded.at`,
  );
  mkdirSync(SHOTS_490, { recursive: true });

  /** How many clocks the conversation is actually painting; at rest the answer is zero. */
  const visibleTimes = (page: Page) =>
    page.locator("[data-message-id] time").evaluateAll(
      (elements) =>
        elements.filter((element) => {
          const style = getComputedStyle(element);
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            element.getBoundingClientRect().width > 0
          );
        }).length,
    );

  const shapes = [
    { size: [1440, 900], theme: "light", label: "1440-claro" },
    { size: [1440, 900], theme: "dark", label: "1440-escuro" },
    { size: [390, 844], theme: "light", label: "390-claro" },
    { size: [390, 844], theme: "dark", label: "390-escuro" },
  ] as const;
  for (const locale of ["pt-BR", "en"] as const) {
    for (const shape of shapes) {
      const context = await browser.newContext({
        baseURL: BASE,
        colorScheme: shape.theme,
        locale,
        storageState: adminState,
        viewport: { width: shape.size[0], height: shape.size[1] },
      });
      await context.addInitScript(
        (value: { locale: string; theme: string }) => {
          localStorage.setItem("openbot.locale", value.locale);
          localStorage.setItem("openbot.theme", value.theme);
        },
        { locale, theme: shape.theme },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(90_000);
      /*
       * The seeded files are fixtures, not a broken image: the screenshots should show the
       * conversation the way a person sees it, not the test's missing uploads.
       */
      for (const pattern of [
        "https://example.com/painel.png",
        "**/api/attachments/not-real",
      ]) {
        await page.route(pattern, (route) =>
          route.fulfill({
            status: 200,
            contentType: "image/png",
            body: readFileSync(
              join(import.meta.dir, "../fixtures/painel-487.png"),
            ),
          }),
        );
      }
      try {
        await page.goto(`${BASE}/channel/${channelId}`, {
          waitUntil: "domcontentloaded",
        });
        await page.getByText("De nada. O relatório está pronto.").waitFor();
        const viewport = page.locator(
          '[data-slot="message-scroller-viewport"]',
        );
        /*
         * The conversation opens at its end. The day labels live above it, so the first capture
         * goes to the top; the second stays at the end, where the last turn's times are.
         */
        await viewport.evaluate((el) => {
          el.scrollTop = 0;
          el.dispatchEvent(new Event("scroll", { bubbles: true }));
        });
        await page.waitForTimeout(500);
        const lang = locale === "en" ? "en" : "pt";
        await page.screenshot({
          path: join(SHOTS_490, `490-hora-dia-${shape.label}-${lang}-topo.png`),
        });
        await viewport.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
          el.dispatchEvent(new Event("scroll", { bubbles: true }));
        });
        await page.waitForTimeout(500);
        /*
         * THE CONVERSATION AT REST HAS NO CLOCKS (#490 review). The CEO asked for the time only on
         * hover; this assertion is what stops the always-on version from coming back unnoticed.
         */
        expect(await visibleTimes(page)).toBe(0);
        await page.screenshot({
          path: join(SHOTS_490, `490-hora-dia-${shape.label}-${lang}-fim.png`),
        });
        if (shape.size[0] === 1440) {
          /*
           * HOVER PROOF, both sides: the clock rides the bar that already carries the emoji and
           * reply. My line puts it at the end of its bar; the agent's puts it first.
           */
          const mine = page.locator('[data-message-id="msg-487-user-3"]');
          await mine.hover();
          await page.waitForTimeout(300);
          expect(
            await mine
              .locator('[data-testid="message-actions"] time')
              .textContent(),
          ).toMatch(/^\d{2}:\d{2}( [AP]M)?$/);
          expect(await visibleTimes(page)).toBe(1);
          await page.screenshot({
            path: join(
              SHOTS_490,
              `490-hora-dia-${shape.label}-${lang}-hover-minha.png`,
            ),
          });
          const agent = page.locator('[data-message-id="msg-487-bot-short"]');
          await agent.hover();
          await page.waitForTimeout(300);
          expect(
            await agent
              .locator('[data-testid="message-actions"] time')
              .textContent(),
          ).toMatch(/^\d{2}:\d{2}( [AP]M)?$/);
          await page.screenshot({
            path: join(
              SHOTS_490,
              `490-hora-dia-${shape.label}-${lang}-hover-agente.png`,
            ),
          });
        }
      } finally {
        await context.close();
      }
    }
  }

  /*
   * THE PHONE HAS NO HOVER (#490 review). A coarse pointer keeps the clock out of the conversation
   * and puts it in the message sheet the hold already opens; this opens that sheet for real, with
   * synthetic touches, and asserts the server's time is the one on screen.
   */
  for (const combo of [
    { theme: "light", locale: "pt-BR", tone: "claro", language: "pt" },
    { theme: "dark", locale: "pt-BR", tone: "escuro", language: "pt" },
    { theme: "light", locale: "en", tone: "claro", language: "en" },
    { theme: "dark", locale: "en", tone: "escuro", language: "en" },
  ] as const) {
    const context = await iphone({ theme: combo.theme, locale: combo.locale });
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    try {
      await page.goto(`${BASE}/channel/${channelId}`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByText("De nada. O relatório está pronto.").waitFor();
      await warmTranscript(page);
      await page.waitForTimeout(500);
      expect(await visibleTimes(page)).toBe(0);
      const cdp = await context.newCDPSession(page);
      await holdMessage(page, cdp, "msg-487-bot-short");
      const menu = page.locator('[data-slot="dialog-content"]');
      await menu.waitFor();
      await page.waitForTimeout(400);
      expect(await menu.locator("time").textContent()).toMatch(
        /^\d{2}:\d{2}( [AP]M)?$/,
      );
      await page.screenshot({
        path: join(
          SHOTS_490,
          `490-hora-dia-390-${combo.tone}-${combo.language}-folha.png`,
        ),
      });
    } finally {
      await context.close();
    }
  }
}, 300_000);
