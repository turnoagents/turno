import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

/**
 * #723 on the mounted app: Stop ends the turn on this screen at once.
 *
 * THE REPORTED WAIT IS THE PROVIDER'S, NOT THE SCREEN'S. `stopTask` already marks the turn stopped
 * and asks CopilotKit to stop, but the composer's Stop and the live line were reading
 * `agent.isRunning`, which only falls when the model's long call closes — 8.9 s in the soak. This
 * file drives the same slow fake model (the "Demore N segundos" script holds the answer for ten
 * seconds or more) and measures the screen from the press.
 *
 * THE LIVE LINE IS THE BAND AT THE END OF THE TRANSCRIPT (#454 part B). It says "Trabalhando…"
 * here because the fake's slow script streams no reasoning; in production the same `busy` flag
 * draws the thinking row's "Pensando…", and both are checked by the same predicate.
 */
const BASE = e2eConfig.baseURL;
const FAKE = process.env.E2E_FAKE_MODEL_URL ?? "";
const SHOTS = process.env.CAPTURES_723 ?? join(tmpdir(), "e2e-723");
mkdirSync(SHOTS, { recursive: true });

const ANSWER = "Oi! Sou o modelo falso do e2e.";
const LIVE = /Pensando…|Thinking…|Trabalhando…|Working…/;

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let botId = "";

beforeAll(async () => {
  const { accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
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
  await waitForFakePlanListed(page, BASE, accountId);

  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Nina",
      title: "Parar na hora",
      roleDescription: "Demora o que for preciso.",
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
  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

type Device = {
  context: BrowserContext;
  page: Page;
  channelId: string;
};

type Combined = {
  width: number;
  height: number;
  theme: "light" | "dark";
  locale: "pt-BR" | "en";
};

/**
 * A device on its own conversation unless a channel is given. Each case gets a fresh channel: a
 * turn left running by an earlier case is a real turn in that channel, and isolation is the test's
 * job, not the product's.
 */
async function device(combo: Combined, channelId?: string): Promise<Device> {
  const context = await browser.newContext({
    baseURL: BASE,
    colorScheme: combo.theme,
    locale: combo.locale,
    storageState: adminState,
    viewport: { height: combo.height, width: combo.width },
  });
  await context.addInitScript(
    (settings: { theme: string; locale: string }) => {
      localStorage.setItem("openbot.locale", settings.locale);
      localStorage.setItem("openbot-theme", settings.theme);
    },
    { theme: combo.theme, locale: combo.locale },
  );
  let target = channelId;
  if (!target) {
    const created = await context.request.post(`${BASE}/api/channels`, {
      data: { agentIds: [botId] },
    });
    if (!created.ok()) throw new Error(`test channel: ${created.status()}`);
    target = ((await created.json()) as { channel: { id: string } }).channel.id;
  }
  const page = await context.newPage();
  await page.goto(`${BASE}/channel/${target}`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByRole("textbox", { name: /Mensagem|Message/ })
    .waitFor({ timeout: 90_000 });
  await awaitComposerReady(page);
  return { context, page, channelId: target };
}

/**
 * THE JOIN COMES FIRST (#700): the composer is disabled while the page replays the thread, and a
 * message typed then is parked. `aria-disabled` is the state; the short grace covers the join's
 * own replay, which has no DOM flag of its own.
 */
async function awaitComposerReady(page: Page) {
  await page.waitForFunction(
    () => {
      const editor = document.querySelector(
        '[data-slot="composer-input"] [role="textbox"]',
      );
      return editor !== null && editor.getAttribute("aria-disabled") !== "true";
    },
    null,
    { timeout: 90_000 },
  );
  await page.waitForTimeout(2_000);
}

const band = (page: Page) => page.locator('[data-slot="work-lines"]');
const box = (page: Page) =>
  page.locator('[contenteditable="true"][role="textbox"]').first();
const stop = (page: Page) =>
  page.getByRole("button", { name: /Parar o agente|Stop the agent/ });

async function say(page: Page, text: string) {
  await box(page).fill(text);
  await page
    .getByRole("button", { name: /^(Enviar mensagem|Send message)$/ })
    .waitFor({ timeout: 60_000 });
  await page.keyboard.press("Enter");
}

/** Put the words behind the turn on purpose; the composer is expected to park them. */
async function park(page: Page, text: string) {
  await box(page).fill(text);
  await page.keyboard.press("Enter");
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
    await Bun.sleep(25);
    last = await probe();
  }
  return last;
}

/** The live words on screen: the band and the thinking row, both drawn from the same busy fact. */
function liveVisible(page: Page): Promise<boolean> {
  return page.evaluate((pattern: string) => {
    const live = new RegExp(pattern);
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const band = document.querySelector('[data-slot="work-lines"]');
    if (band && visible(band)) return true;
    return [
      ...document.querySelectorAll('[data-testid="reasoning-card"]'),
    ].some((node) => visible(node) && live.test(node.textContent ?? ""));
  }, LIVE.source);
}

/** The two things the acceptance names, gone together, read in one round trip. */
function gone(page: Page): Promise<boolean> {
  return page.evaluate((pattern: string) => {
    if (document.querySelector('[data-testid="composer-stop"]')) return false;
    const live = new RegExp(pattern);
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const band = document.querySelector('[data-slot="work-lines"]');
    if (band && visible(band)) return false;
    return ![
      ...document.querySelectorAll('[data-testid="reasoning-card"]'),
    ].some((node) => visible(node) && live.test(node.textContent ?? ""));
  }, LIVE.source);
}

async function fakeReset() {
  if (!FAKE) throw new Error("E2E_FAKE_MODEL_URL is not set");
  const response = await fetch(`${FAKE}/reset`, { method: "POST" });
  if (!response.ok) throw new Error(`fake reset: ${response.status()}`);
}

type FakeRequest = { body: Record<string, unknown> };

/** The last person message in either shape the fake model receives. */
function lastUserText(body: Record<string, unknown>): string {
  const text = (content: unknown): string => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join("\n");
  };
  for (const key of ["input", "messages"] as const) {
    const value = body[key];
    if (typeof value === "string") return value;
    if (!Array.isArray(value)) continue;
    for (let index = value.length - 1; index >= 0; index -= 1) {
      const item = value[index] as Record<string, unknown>;
      if (item?.role === "user") return text(item.content);
    }
  }
  return "";
}

async function fakeRequests(): Promise<FakeRequest[]> {
  if (!FAKE) throw new Error("E2E_FAKE_MODEL_URL is not set");
  const response = await fetch(`${FAKE}/requests`);
  if (!response.ok) throw new Error(`fake requests: ${response.status()}`);
  return ((await response.json()) as { requests: FakeRequest[] }).requests;
}

/**
 * Press Stop with a slow turn on screen and measure the screen, not the provider.
 *
 * The 300 ms screenshot is taken whatever happened: on the old code it is the capture of the bug,
 * with the button and the live line still up; on the fix it is the quiet screen.
 */
async function pressAndMeasure(
  page: Page,
  capture: (state: "antes" | "depois") => string,
  label: string,
  settleMs = 250,
) {
  await band(page).waitFor({ timeout: 30_000 });
  await until(
    "the live words",
    () => liveVisible(page),
    (live) => live,
  );
  await stop(page).waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(settleMs);
  await page.screenshot({ path: capture("antes") });

  await stop(page).click();
  /*
   * THE CLOCK STARTS WHEN THE EVENT LANDED. Playwright waits for the button to be stable before
   * pressing, and that wait belongs to the harness; the person's press is the dispatch.
   */
  const pressedAt = Date.now();
  /* Poll while the 300 ms window is open, so the number is when the screen went quiet. */
  let elapsed = -1;
  while (Date.now() - pressedAt <= 300) {
    const askedAt = Date.now() - pressedAt;
    if (await gone(page)) {
      elapsed = askedAt;
      break;
    }
    await page.waitForTimeout(5);
  }
  const beforeShot = 300 - (Date.now() - pressedAt);
  if (beforeShot > 0) await page.waitForTimeout(beforeShot);
  const atShot = Date.now() - pressedAt;
  const quietAtShot = await gone(page);
  await page.screenshot({ path: capture("depois") });

  while (elapsed < 0 || !(await gone(page))) {
    if (Date.now() - pressedAt > 20_000) break;
    await page.waitForTimeout(20);
    if (elapsed < 0 && (await gone(page))) elapsed = Date.now() - pressedAt;
  }
  if (elapsed < 0) elapsed = Date.now() - pressedAt;
  const quiet = await gone(page);
  console.log(
    JSON.stringify({
      case: "723",
      scenario: label,
      atShot,
      quietAtShot,
      elapsed,
      quiet,
    }),
  );
  expect(quietAtShot).toBe(true);
  expect(elapsed).toBeLessThanOrEqual(300);
}

const combos: readonly (Combined & {
  tone: "claro" | "escuro";
  language: "pt" | "en";
})[] = [
  {
    width: 1440,
    height: 900,
    theme: "light",
    locale: "pt-BR",
    tone: "claro",
    language: "pt",
  },
  {
    width: 1440,
    height: 900,
    theme: "light",
    locale: "en",
    tone: "claro",
    language: "en",
  },
  {
    width: 1440,
    height: 900,
    theme: "dark",
    locale: "pt-BR",
    tone: "escuro",
    language: "pt",
  },
  {
    width: 1440,
    height: 900,
    theme: "dark",
    locale: "en",
    tone: "escuro",
    language: "en",
  },
  {
    width: 390,
    height: 844,
    theme: "light",
    locale: "pt-BR",
    tone: "claro",
    language: "pt",
  },
  {
    width: 390,
    height: 844,
    theme: "light",
    locale: "en",
    tone: "claro",
    language: "en",
  },
  {
    width: 390,
    height: 844,
    theme: "dark",
    locale: "pt-BR",
    tone: "escuro",
    language: "pt",
  },
  {
    width: 390,
    height: 844,
    theme: "dark",
    locale: "en",
    tone: "escuro",
    language: "en",
  },
];

for (const combo of combos) {
  test(`#723 ${combo.width} ${combo.tone} ${combo.language}: Stop e a linha somem em ≤300 ms`, async () => {
    const { context, page } = await device(combo);
    try {
      await say(page, "Demore 12 segundos e então responda.");
      await pressAndMeasure(
        page,
        (state) =>
          join(
            SHOTS,
            `723-${combo.width}-${combo.tone}-${combo.language}-${state}.png`,
          ),
        `${combo.width}-${combo.tone}-${combo.language}`,
      );
    } finally {
      await context.close();
    }
  }, 180_000);
}

test("#723 raciocínio: a linha viva do turno parado some no clique", async () => {
  const { context, page } = await device({
    width: 1440,
    height: 900,
    theme: "light",
    locale: "pt-BR",
  });
  try {
    /* The fake streams a reasoning summary and then pauses five seconds before the tool call. */
    await say(page, "raciocine sobre https://example.com");
    await pressAndMeasure(
      page,
      (state) => join(SHOTS, `723-raciocinio-${state}.png`),
      "raciocinio",
    );
  } finally {
    await context.close();
  }
}, 180_000);

test("#723 segundo aparelho: A para o turno que B começou, sem esperar o provedor", async () => {
  const first = await device({
    width: 1440,
    height: 900,
    theme: "light",
    locale: "pt-BR",
  });
  let second: Device | undefined;
  try {
    second = await device(
      { width: 1440, height: 900, theme: "light", locale: "pt-BR" },
      first.channelId,
    );
    /* B starts the slow turn; A is the screen that presses Stop, with no turn id of its own. */
    await say(second.page, "Demore 15 segundos e então responda.");
    /*
     * A MUST HAVE JOINED THE RUN BEFORE THE PRESS. The channel's busy announcement arrives before
     * the run does, and stopping in that gap is a different (already quick) path; the reported wait
     * is the joined run whose provider call is still open, so the press waits out the join.
     */
    await pressAndMeasure(
      first.page,
      (state) => join(SHOTS, `723-segundo-aparelho-${state}.png`),
      "segundo-aparelho",
      3_000,
    );
  } finally {
    await second?.context.close();
    await first.context.close();
  }
}, 180_000);

test("#723 nova mensagem logo depois: um run parado e um novo, sem duplicar", async () => {
  await fakeReset();
  const { context, page } = await device({
    width: 1440,
    height: 900,
    theme: "light",
    locale: "pt-BR",
  });
  try {
    const slow = "Demore 12 segundos e então responda.";
    await say(page, slow);
    await pressAndMeasure(
      page,
      (state) => join(SHOTS, `723-nova-mensagem-${state}.png`),
      "nova-mensagem-parar",
    );
    /* The person keeps talking at once: the words may wait in the queue, and must still go once. */
    await page.waitForTimeout(350);
    await park(page, "diga oi");
    await page.getByText(ANSWER, { exact: true }).waitFor({ timeout: 60_000 });
    expect(await page.getByText(ANSWER, { exact: true }).count()).toBe(1);
    expect(await page.getByText(slow, { exact: false }).count()).toBe(1);

    const requests = await fakeRequests();
    const users = requests.map((request) => lastUserText(request.body));
    console.log(
      JSON.stringify({
        case: "723",
        scenario: "nova-mensagem",
        requests: users,
      }),
    );
    expect(users.filter((text) => text.includes("Demore")).length).toBe(1);
    expect(users.filter((text) => /diga oi/i.test(text)).length).toBe(1);
    expect(requests.length).toBe(2);
  } finally {
    await context.close();
  }
}, 180_000);
