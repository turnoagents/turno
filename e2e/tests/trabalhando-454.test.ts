import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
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
  psqlE2e as psql,
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

/**
 * #454 part A on the mounted app: the working band in the composer.
 *
 * THE FAKE MODEL'S "Demore N segundos" SCRIPT keeps a text turn in flight for as long as the
 * message asks, up to thirty seconds — the window this needs: long enough to read the clock, park
 * five messages behind it, remove them and open a second device. The model never runs a tool here;
 * the function's tool/reasoning branches are proved in `app/tests/working-step-454.test.ts`.
 */
const BASE = e2eConfig.baseURL;
const SHOTS = process.env.CAPTURES_454 ?? join(tmpdir(), "e2e-454");
mkdirSync(SHOTS, { recursive: true });

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let botId = "";
let helperId = "";
let adminUserId = "";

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
  const { userId, accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
  adminUserId = userId;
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
      name: "Marta",
      title: "Trabalho longo",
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

  /* A second Bot, for the group case: each agent draws its own working line (#454 part B). */
  const helper = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Bento",
      title: "Trabalho em grupo",
      roleDescription: "Demora o que for preciso, em grupo.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(helper.status()))
    throw new Error(`helper agent: ${helper.status()}`);
  helperId = ((await helper.json()) as { agent: { id: string } }).agent.id;
  const helperSaved = await page.request.patch(
    `${BASE}/api/agents/${helperId}`,
    {
      data: {
        model: { provider: "openai", model: "gpt-6-luna", accountId },
      },
    },
  );
  if (!helperSaved.ok())
    throw new Error(`helper model: ${helperSaved.status()}`);

  await context.close();
}, 300_000);

afterAll(async () => {
  await browser?.close();
});

/**
 * A device on a channel. With no `channelId`, the test gets a channel of its own: a turn left
 * running by an earlier test is a real turn in the channel, and with turn ids it rightly shows on
 * every device looking at it — isolation is the test's job, not the product's.
 */
async function phone(locale = "pt-BR", options: { channelId?: string } = {}) {
  const context = await browser.newContext({
    baseURL: BASE,
    locale,
    storageState: adminState,
    viewport: { height: 844, width: 390 },
  });
  await context.addInitScript((language: string) => {
    localStorage.setItem("openbot.locale", language);
    localStorage.setItem("openbot-theme", "light");
  }, locale);
  let target = options.channelId;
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
 * THE JOIN COMES FIRST (#700). While the page replays the thread the composer is disabled, and a
 * message typed then is parked: the run starts on the server but the screen keeps the row in the
 * queue and never draws the work line. `aria-disabled` on the editor is the state itself, not a
 * label that happens to be true before anything is typed; the short grace covers the join's own
 * replay, which has no DOM flag of its own.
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
  await page.waitForTimeout(2_500);
}

/* The working line lives at the end of the conversation now (#454 part B), not in the pill. */
const band = (page: Page) => page.locator('[data-slot="work-lines"]');
const tray = (page: Page) => page.locator('[data-slot="queue-tray"]');
const queueRows = (page: Page) =>
  tray(page).locator('[data-testid="queued-message"]');
const box = (page: Page) =>
  page.locator('[contenteditable="true"][role="textbox"]').first();
const stop = (page: Page) =>
  page.getByRole("button", { name: /Parar o agente|Stop the agent/ });

async function say(page: Page, text: string) {
  await box(page).fill(text);
  /*
   * A MESSAGE TYPED WHILE THE CONVERSATION IS BUSY IS PARKED, not sent (#700). The composer says so
   * on its own action: "Queue message" while it would park, "Send message" once the turn can start.
   * Waiting for that label after the words are in the box is the readiness signal; pressing Enter
   * earlier left the turn queued and no work line ever started.
   */
  await page
    .getByRole("button", { name: /^(Enviar mensagem|Send message)$/ })
    .waitFor({ timeout: 60_000 });
  await page.keyboard.press("Enter");
}

/** Put a message behind the turn on purpose; the composer is expected to say "Queue message". */
async function park(page: Page, text: string) {
  await box(page).fill(text);
  await page.keyboard.press("Enter");
}

/**
 * Clicks the queue's remove buttons until no row is left.
 *
 * THE DRAIN KEEPS THE BAND UP. A turn that ends with messages still parked starts another one with
 * them, so Stop with a full queue leaves a band behind — correct behaviour, and the reason a test
 * that wants the band gone empties the queue first. The row count is read again after every click
 * instead of trusting one `count()`: the click lands asynchronously, and the old loop could see no
 * button for a moment and leave the last row to drain after the Stop.
 */
async function emptyQueue(page: Page) {
  const rows = queueRows(page);
  const removes = tray(page).getByRole("button", {
    name: /Remover mensagem da fila|Remove queued message/,
  });
  await until(
    "the queue to empty",
    async () => {
      const count = await rows.count();
      if (count > 0 && (await removes.count()) > 0) {
        await removes
          .first()
          .click({ timeout: 5_000 })
          .catch(() => {});
      }
      return count;
    },
    (count) => count === 0,
    60_000,
  );
  expect(await tray(page).count()).toBe(0);
}

test("opens without a line; the band has the step, a clock and the queue; remove and Stop", async () => {
  const { context, page } = await phone();
  // #465: a conversation opened with nothing in flight has no working line.
  expect(await band(page).count()).toBe(0);

  await say(page, "Demore 25 segundos");
  await band(page).waitFor({ timeout: 30_000 });
  // The turn is in flight; the band names the state, before any tool or reasoning arrives.
  expect(await band(page).getByRole("status").innerText()).toMatch(
    /Pensando|Thinking|Trabalhando|Working/,
  );
  // The step words are readable at the size they are drawn (#454): 4.5:1 on the composer.
  const contrast = await band(page)
    .getByRole("status")
    .evaluate((element) => {
      const rgb = (value: string) => {
        const match = value.match(/rgba?\(([^)]+)\)/);
        if (!match) return null;
        const [r, g, b, a = 1] = match[1].split(",").map(Number);
        return { r, g, b, a };
      };
      const luminance = (color: { r: number; g: number; b: number }) => {
        const channel = (value: number) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return (
          0.2126 * channel(color.r) +
          0.7152 * channel(color.g) +
          0.0722 * channel(color.b)
        );
      };
      const fg = rgb(getComputedStyle(element).color);
      let node: HTMLElement | null = element as HTMLElement;
      let bg: { r: number; g: number; b: number; a: number } | null = null;
      while (node && !bg) {
        const candidate = rgb(getComputedStyle(node).backgroundColor);
        if (candidate && candidate.a > 0.5) bg = candidate;
        node = node.parentElement;
      }
      if (!fg || !bg) return null;
      const first = luminance(fg);
      const second = luminance(bg);
      return (
        (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
      );
    });
  expect(contrast).not.toBeNull();
  expect(contrast ?? 0).toBeGreaterThanOrEqual(4.5);

  // The clock is real and moves once a second, without the line changing.
  const clock = band(page).locator('[data-slot="work-line-time"]');
  await clock.waitFor();
  const first = await clock.innerText();
  await page.waitForTimeout(1_300);
  const second = await clock.innerText();
  expect(second).not.toBe(first);
  expect(first).toMatch(/^\d+:\d{2}$/);

  // Five messages parked behind the turn: three lines and "2 more".
  for (let index = 1; index <= 5; index += 1)
    await park(page, `mensagem ${index}`);
  const rows = queueRows(page);
  await until(
    "the queue rows",
    () => rows.count(),
    (count) => count === 3,
  );
  expect(await tray(page).innerText()).toContain("mais 2");
  expect(await tray(page).innerText()).toContain("mensagem 1");
  expect(await tray(page).innerText()).toContain("mensagem 3");
  expect(await tray(page).innerText()).not.toContain("mensagem 4");

  // Removing the first leaves four: three lines and one more.
  await tray(page)
    .getByRole("button", { name: /Remover mensagem da fila: mensagem 1/ })
    .click();
  await until(
    "the row to leave",
    () => tray(page).innerText(),
    (text) => !text.includes("mensagem 1") && text.includes("mais 1"),
  );

  // Stop ends the turn; the band goes with it. The queue has to be empty first: a drain would
  // start another turn and keep the band up, as test 4 says about its capture loop. The band can
  // be up a moment before the run reaches the wire (#465), when Stop is not drawn yet: wait for
  // the button instead of reading it once, or the turn runs on with nobody having stopped it.
  await emptyQueue(page);
  await stop(page).waitFor({ state: "visible", timeout: 30_000 });
  await stop(page).click();
  await band(page).waitFor({ state: "hidden", timeout: 30_000 });
  await context.close();
}, 180_000);

test("a second device shows the same line, without inventing a clock", async () => {
  const { context: first, page, channelId } = await phone();
  // The other device is already on the thread, so it subscribes to the run the first one starts.
  const { context: second, page: other } = await phone("en", { channelId });
  await say(page, "Demore 12 segundos");
  await band(page).waitFor({ timeout: 30_000 });
  expect(await band(page).locator('[data-slot="work-line-time"]').count()).toBe(
    1,
  );

  await band(other).waitFor({ timeout: 30_000 });
  expect(await band(other).innerText()).toMatch(
    /Pensando|Thinking|Trabalhando|Working/,
  );
  // No instant this browser saw: the clock hides instead of counting from zero.
  expect(
    await band(other).locator('[data-slot="work-line-time"]').count(),
  ).toBe(0);

  await stop(page).click();
  await band(page).waitFor({ state: "hidden", timeout: 30_000 });
  await first.close();
  await second.close();
}, 180_000);

test("leaving and coming back on the same phone keeps the clock and the step", async () => {
  /*
   * THE SAME DEVICE'S TURN OUTLIVES THE SCREEN (#454 C). The clock used to be a ref in the screen
   * that unmounted; coming back showed "Working…" with no time and no step. The start is this tab's
   * own memory now, tied to the person's message, and the turn is still the same one.
   */
  const { context, page } = await phone();
  const seconds = (text: string) => {
    const match = text.match(/(\d+):(\d+)/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
  };
  await say(page, "Demore 25 segundos");
  await band(page).waitFor({ timeout: 30_000 });
  const beforeTime = band(page).locator('[data-slot="work-line-time"]');
  await beforeTime.waitFor({ timeout: 20_000 });
  expect(await band(page).getByRole("status").first().innerText()).toMatch(
    /Pensando|Thinking/,
  );
  const before = seconds(await beforeTime.innerText());

  /*
   * THE SAME TAB'S SPA ROUTE, NOT A RELOAD. Reloading drops the live channel state; leaving through
   * the app and coming back keeps the socket and the turn, which is the case the person sees.
   */
  await page
    .getByRole("button", { name: /Abrir navegação|Open navigation/ })
    .first()
    .click();
  await page.waitForTimeout(500);
  await page.locator('a[href="/"]').first().click();
  await page.waitForTimeout(900);
  await page.goBack();
  await page.waitForTimeout(1_500);
  await band(page).waitFor({ timeout: 30_000 });
  const afterTime = band(page).locator('[data-slot="work-line-time"]');
  await afterTime.waitFor({ timeout: 20_000 });
  expect(await band(page).getByRole("status").first().innerText()).toMatch(
    /Pensando|Thinking/,
  );
  expect(seconds(await afterTime.innerText())).toBeGreaterThanOrEqual(before);
  /*
   * LET THE 6s TURN FINISH BEFORE LEAVING. The next tests share the Bot and the fake model account;
   * a turn left running kept the following test's composer busy and moved it 8 px (the CLS case).
   */
  await page
    .getByText("Pronto.", { exact: true })
    .last()
    .waitFor({ timeout: 20_000 })
    .catch(() => undefined);
  await context.close();
}, 180_000);

test("a turn another device starts shows after my Stop, and the one I stopped does not", async () => {
  /*
   * THE P3 OF #454, END TO END. A stops a long turn; the server keeps answering it for as long as
   * the fake model sleeps. B starts a new turn on the same channel. A must show the new one — and
   * must not show the old one again when its turn ends on the wire.
   */
  const { context: first, page, channelId } = await phone();
  const { context: second, page: other } = await phone("en", { channelId });

  await say(page, "Demore 25 segundos");
  await band(page).waitFor({ timeout: 30_000 });
  await stop(page).waitFor({ state: "visible", timeout: 30_000 });
  await stop(page).click();
  await band(page).waitFor({ state: "hidden", timeout: 30_000 });

  // The old turn is still winding down on the server: hidden stays hidden.
  await page.waitForTimeout(2_000);
  expect(await band(page).isVisible()).toBe(false);

  // A new turn from the other device: the line comes back on this one. Slow, because the line is
  // gone as soon as the answer starts to come out, and this test is about whose turn it is.
  await say(other, "Demore 12 segundos");
  await band(page).waitFor({ timeout: 30_000 });
  expect(await band(page).innerText()).toMatch(
    /Pensando|Thinking|Trabalhando|Working|Escrevendo|Writing/,
  );

  // And it leaves when that turn ends, without waiting for the old one.
  await band(page).waitFor({ state: "hidden", timeout: 30_000 });
  const ended = await band(page).isVisible();
  expect(ended).toBe(false);

  await first.close();
  await second.close();
}, 180_000);

test("the step changes from the reasoning title to the tool's number", async () => {
  const { context, page } = await phone();
  await say(page, "raciocine sobre https://example.com");
  await band(page).waitFor({ timeout: 30_000 });
  // The reasoning summary streams before the call; its last title is the step. The label lives
  // inside the line's expandable button, so the accessibility tree flattens its role — read it by
  // its own attribute instead of by role.
  const status = band(page).locator('[role="status"]').first();
  await until(
    "the reasoning title",
    () => status.innerText(),
    (text) => /Verificando a página|Ligando a fonte à resposta/.test(text),
  );
  expect(await status.innerText()).not.toMatch(/Pensando|Thinking/);
  await page.screenshot({
    path: join(SHOTS, "454-390-passo-raciocinio-claro-pt.png"),
  });

  /*
   * THE STEP NUMBER IS READ FROM THE FINISHED WORK BLOCK. The live line hides the moment the first
   * words arrive (#1024), so the short window between the tool call and the answer is not a stable
   * place to read it; the transcript keeps the same count afterwards ("2 passos"). The reasoning
   * title above is the live half, already asserted.
   */
  await page
    .getByText("Encontrei a informação na página. [1]", { exact: false })
    .first()
    .waitFor({ timeout: 60_000 });
  const workBlock = page.locator('[data-slot="work-block"]').last();
  await workBlock.waitFor({ timeout: 20_000 });
  expect(await workBlock.innerText()).toMatch(
    /passo \d+|step \d+|\d+ passos|\d+ steps/,
  );
  const chevron = band(page).locator('[data-slot="work-line-chevron"]');
  if (await chevron.count()) {
    const box = await chevron.first().boundingBox();
    expect(box?.width).toBe(14);
    expect(box?.height).toBe(14);
  }
  await page.screenshot({
    path: join(SHOTS, "454-390-passo-ferramenta-claro-pt.png"),
  });
  if (
    await stop(page)
      .isVisible()
      .catch(() => false)
  )
    await stop(page).click();
  await band(page).waitFor({ state: "hidden", timeout: 30_000 });
  await context.close();
}, 180_000);

test("the composer does not jump between thinking, step and text", async () => {
  /*
   * THE CLS OF THE FOOTER (#454 part B). The working line used to live inside the pill, so every
   * "Thinking…" → step → answer changed the pill's height and moved the composer. It lives at the
   * end of the conversation now: the form is pinned to the bottom, and its top must not move while
   * the turn goes through thinking, a tool and the first words.
   *
   * THE DRAFT'S OWN GROWTH IS NOT THE TURN. A draft long enough to wrap the line makes the composer
   * grow before anything is sent (48 → 56 px for a frame, then 74 px with the controls on their
   * second row, 48 px again when the words leave). That is the composer's layout for the draft,
   * present with no turn on screen, and the old measurement window charged its 8 px to #454. The
   * sampler starts once the message is gone, the line is up and the form is back at rest; from
   * thinking to the first words, this top must not move.
   */
  const { context, page } = await phone();
  await say(page, "raciocine sobre https://example.com");
  await band(page).waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => {
    const form = document.querySelector('[data-slot="composer"]');
    return form !== null && form.getBoundingClientRect().height < 60;
  });
  await page.evaluate(() => {
    const store = window as unknown as { __tops: number[]; __stop: () => void };
    store.__tops = [];
    let running = true;
    const tick = () => {
      const form = document.querySelector('[data-slot="composer"]');
      if (form) store.__tops.push(form.getBoundingClientRect().top);
      if (running) requestAnimationFrame(tick);
    };
    tick();
    store.__stop = () => {
      running = false;
    };
  });
  await page
    .getByText("Encontrei a informação na página. [1]", { exact: false })
    .first()
    .waitFor({ timeout: 60_000 });
  const tops = await page.evaluate(() => {
    const store = window as unknown as { __tops: number[]; __stop: () => void };
    store.__stop();
    return store.__tops;
  });
  expect(tops.length).toBeGreaterThan(10);
  const min = Math.min(...tops);
  const max = Math.max(...tops);
  console.log(
    `CLS do rodapé: ${tops.length} quadros, topo entre ${min.toFixed(1)} e ${max.toFixed(1)} px, delta ${(max - min).toFixed(1)} px`,
  );
  // A sub-pixel change is rounding; a band appearing/disappearing inside the pill moved it 30+ px.
  expect(max - min).toBeLessThan(1);
  await context.close();
}, 120_000);

test("the work line and the tray match the Figma code, measured in the DOM", async () => {
  /*
   * THE BOARD'S MEASUREMENTS, READ OFF THE DOM (Atlas, 25/11). The Figma code is the source of the
   * numbers: face 24, gap 8, Corpo/Padrão 14/22, Legenda/Padrão 12/16, chevron 14, tray 12 px above
   * the field, items 8, dashed 1 (4/3), radius 12, padding 12/6, 246/480, remove target 44.
   */
  const cells = [
    { width: 390, height: 844, theme: "light", locale: "pt-BR" },
    { width: 390, height: 844, theme: "dark", locale: "pt-BR" },
    { width: 1440, height: 900, theme: "light", locale: "pt-BR" },
  ] as const;
  const all: Record<string, unknown> = {};
  for (const cell of cells) {
    const context = await browser.newContext({
      baseURL: BASE,
      colorScheme: cell.theme,
      locale: cell.locale,
      storageState: adminState,
      viewport: { height: cell.height, width: cell.width },
    });
    await context.addInitScript(
      (settings: { theme: string; locale: string }) => {
        localStorage.setItem("openbot.locale", settings.locale);
        localStorage.setItem("openbot.theme", settings.theme);
      },
      { theme: cell.theme, locale: cell.locale },
    );
    const page = await context.newPage();
    const created = await page.request.post(`${BASE}/api/channels`, {
      data: { agentIds: [botId] },
    });
    if (![200, 201].includes(created.status()))
      throw new Error(`measure channel: ${created.status()}`);
    const channel = ((await created.json()) as { channel: { id: string } })
      .channel.id;
    await page.goto(`${BASE}/channel/${channel}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByRole("textbox", { name: /Mensagem|Message/ })
      .waitFor({ timeout: 90_000 });
    await awaitComposerReady(page);
    await say(page, "Demore 20 segundos");
    await page.locator('[data-slot="work-line"]').waitFor({ timeout: 30_000 });
    await park(
      page,
      "Confira também as vendas da região Sul e compare com o mês passado antes de fechar o relatório.",
    );
    await park(page, "E mande para a Marina.");
    await page.locator('[data-slot="queue-tray"]').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(300);

    const cellName = `${cell.width}-${cell.theme}`;
    const measured = await page.evaluate(() => {
      const q = (selector: string) => document.querySelector(selector);
      const rect = (element: Element) => {
        const box = element.getBoundingClientRect();
        return {
          height: Number(box.height.toFixed(2)),
          width: Number(box.width.toFixed(2)),
          x: Number(box.x.toFixed(2)),
          y: Number(box.y.toFixed(2)),
        };
      };
      const type = (element: Element) => {
        const style = getComputedStyle(element);
        return {
          color: style.color,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
        };
      };
      const line = q('[data-slot="work-line"]');
      if (!line) throw new Error("no work line");
      const row = line.firstElementChild;
      if (!row) throw new Error("no row");
      const face = row.firstElementChild;
      if (!face) throw new Error("no face");
      const label = line.querySelector('[role="status"]');
      const time = line.querySelector('[data-slot="work-line-time"]');
      if (!label || !time) throw new Error("no label or time");
      const tray = q('[data-slot="queue-tray"]');
      const items = tray
        ? Array.from(tray.querySelectorAll('[data-testid="queued-message"]'))
        : [];
      const bubble = items[0]?.querySelector('[data-slot="queued-bubble"]');
      const bubbleText = bubble?.querySelector("span.line-clamp-2");
      const status = items[0]?.firstElementChild;
      const remove = items[0]?.querySelector("button[aria-label]");
      const dash = bubble?.querySelector("svg rect");
      const composer = q('[data-slot="composer"]');
      if (
        !tray ||
        items.length < 2 ||
        !bubble ||
        !bubbleText ||
        !status ||
        !remove ||
        !dash ||
        !composer
      )
        throw new Error("the tray is not complete");
      const bubbleStyle = getComputedStyle(bubble);
      const removeBox = remove.getBoundingClientRect();
      const centerX = removeBox.left + removeBox.width / 2;
      const centerY = removeBox.top + removeBox.height / 2;
      const inRemove = (dx: number) => {
        const hit = document.elementFromPoint(centerX + dx, centerY);
        return hit !== null && remove.contains(hit);
      };
      return {
        bubble: {
          ...rect(bubble),
          borderRadius: bubbleStyle.borderRadius,
          maxWidth: bubbleStyle.maxWidth,
          padding: bubbleStyle.padding,
        },
        bubbleText: { ...rect(bubbleText), ...type(bubbleText) },
        composer: rect(composer),
        dash: {
          array: dash.getAttribute("stroke-dasharray"),
          width: dash.getAttribute("stroke-width"),
        },
        face: rect(face),
        gap: Number(
          (
            label.getBoundingClientRect().left -
            face.getBoundingClientRect().right
          ).toFixed(2),
        ),
        itemGap: Number(
          (
            items[1]!.getBoundingClientRect().top -
            items[0]!.getBoundingClientRect().bottom
          ).toFixed(2),
        ),
        label: { ...rect(label), ...type(label) },
        remove: {
          hitLeft: inRemove(-(removeBox.width / 2 + 7)),
          hitRight: inRemove(removeBox.width / 2 + 7),
          visual: rect(remove),
        },
        row: rect(row),
        status: type(status),
        time: { ...rect(time), ...type(time) },
        tray: rect(tray),
        trayGap: Number(
          (
            composer.getBoundingClientRect().top -
            tray.getBoundingClientRect().bottom
          ).toFixed(2),
        ),
      };
    });
    all[cellName] = measured;

    const m = measured as {
      bubble: { borderRadius: string; maxWidth: string; padding: string };
      bubbleText: { fontSize: string; lineHeight: string };
      dash: { array: string; width: string };
      face: { height: number; width: number };
      gap: number;
      itemGap: number;
      label: { fontSize: string; lineHeight: string };
      remove: {
        hitLeft: boolean;
        hitRight: boolean;
        visual: { height: number; width: number };
      };
      row: { height: number };
      time: { fontSize: string; lineHeight: string };
      trayGap: number;
    };
    expect({ height: m.face.height, width: m.face.width }).toEqual({
      height: 24,
      width: 24,
    });
    expect(m.gap).toBe(8);
    expect(m.label.fontSize).toBe("14px");
    expect(m.label.lineHeight).toBe("22px");
    expect(m.time.fontSize).toBe("12px");
    expect(m.time.lineHeight).toBe("16px");
    expect(m.trayGap).toBe(12);
    expect(m.itemGap).toBe(8);
    expect(m.dash).toEqual({ array: "4 3", width: "1" });
    expect(m.bubble.padding).toBe("6px 12px");
    expect(m.bubble.borderRadius).toBe("12px");
    expect(m.bubble.maxWidth).toBe(cell.width === 390 ? "246px" : "480px");
    expect(m.bubbleText.fontSize).toBe("14px");
    expect(m.bubbleText.lineHeight).toBe("22px");
    expect({
      height: m.remove.visual.height,
      width: m.remove.visual.width,
    }).toEqual({ height: 28, width: 28 });
    expect(m.remove.hitLeft).toBe(true);
    expect(m.remove.hitRight).toBe(true);
    expect(m.row.height).toBe(32);
    console.log(`medidas ${cellName}`, JSON.stringify(measured));
    await context.close();
  }
  writeFileSync(
    join(SHOTS, "medicoes.json"),
    `${JSON.stringify(all, null, 2)}\n`,
  );
}, 240_000);

test("a group draws one line per agent working, with each name", async () => {
  /*
   * THE GROUP FRAME OF THE DESIGN (#454 part B). The server runs a group's Bots one at a time, and
   * that headless path is not what this ticket changes; what is proved here is the drawing the
   * status rows feed: one line per agent running, each with its own face and name, instead of a
   * single anonymous "an agent is working". The rows are written the way the group sweep writes
   * them (status `running`, empty text), as the #473 e2e writes its failed hop.
   */
  const context = await browser.newContext({
    baseURL: BASE,
    locale: "pt-BR",
    storageState: adminState,
    viewport: { width: 390, height: 844 },
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  const page = await context.newPage();
  const created = await page.request.post(`${BASE}/api/groups`, {
    data: { agentIds: [botId, helperId] },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`group: ${created.status()}`);
  const groupId = ((await created.json()) as { channel: { id: string } })
    .channel.id;
  const stamp = Date.now();
  psql(
    `insert into group_messages (id, channel_id, owner_user_id, agent_id, thread_id, text, status, created_at) values
     ('e2e-group-${stamp}-person', '${groupId}', '${adminUserId}', null, null, 'Como ficou o relatório da semana?', 'completed', now() - interval '3 seconds'),
     ('e2e-group-${stamp}-marta', '${groupId}', '${adminUserId}', '${botId}', null, '', 'running', now() - interval '2 seconds'),
     ('e2e-group-${stamp}-bento', '${groupId}', '${adminUserId}', '${helperId}', null, '', 'running', now() - interval '1 second')`,
  );

  await page.goto(`${BASE}/group/${groupId}`, {
    waitUntil: "domcontentloaded",
  });
  const lines = page.locator('[data-slot="work-line"]');
  await lines.first().waitFor({ timeout: 90_000 });
  await until(
    "one line per agent",
    () => lines.allInnerTexts(),
    (texts) => {
      const all = texts.join(" ");
      return all.includes("Marta") && all.includes("Bento");
    },
    60_000,
  );
  const texts = await lines.allInnerTexts();
  expect(texts).toHaveLength(2);
  expect(texts.join(" ")).toContain("Marta");
  expect(texts.join(" ")).toContain("Bento");
  // Each line carries the agent's face, not an anonymous "Thinking".
  expect(await lines.locator("svg").count()).toBeGreaterThan(0);
  const nameType = await page.evaluate(() => {
    const name = document.querySelector('[data-slot="work-line-name"]');
    if (!name) return null;
    const style = getComputedStyle(name);
    return {
      color: style.color,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
    };
  });
  console.log("medida grupo", JSON.stringify(nameType));
  expect(nameType).toEqual({
    color: "rgb(27, 27, 27)",
    fontSize: "13px",
    fontWeight: "500",
    lineHeight: "20px",
  });
  // The person's own row right-aligns once the session read lands; the shot waits for it.
  await page.waitForTimeout(2_000);
  await page.screenshot({
    path: join(SHOTS, "454-390-grupo-claro-pt.png"),
  });
  await context.close();
}, 240_000);

test("capturas do modelo B: parado e com fila", async () => {
  const combinations = [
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
      theme: "dark",
      locale: "pt-BR",
      tone: "escuro",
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
      locale: "en",
      tone: "escuro",
      language: "en",
    },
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
      theme: "dark",
      locale: "pt-BR",
      tone: "escuro",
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
      locale: "en",
      tone: "escuro",
      language: "en",
    },
  ] as const;
  for (const combo of combinations) {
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
    const page = await context.newPage();
    const created = await context.request.post(`${BASE}/api/channels`, {
      data: { agentIds: [botId] },
    });
    if (!created.ok()) throw new Error(`capture channel: ${created.status()}`);
    const combosChannel = (
      (await created.json()) as { channel: { id: string } }
    ).channel.id;
    await page.goto(`${BASE}/channel/${combosChannel}`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByRole("textbox", { name: /Mensagem|Message/ })
      .waitFor({ timeout: 90_000 });
    await awaitComposerReady(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    // One quick turn first, so "parado" is a conversation and not an empty channel.
    await say(page, "diga oi");
    await page
      .getByText("Oi! Sou o modelo falso do e2e.")
      .waitFor({ timeout: 30_000 });
    await page.waitForTimeout(400);
    const name = (state: string) =>
      join(
        SHOTS,
        `454-${combo.width}-${state}-${combo.tone}-${combo.language}.png`,
      );
    await page.screenshot({ path: name("parado") });

    await say(page, "Demore 20 segundos");
    await band(page).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(600);
    // One row is long enough to be cut in a single line; the other is short.
    await park(
      page,
      "Confira também as vendas da região Sul e compare com o mês passado antes de fechar o relatório.",
    );
    await park(page, "E mande para a Marina.");
    await until(
      "the two queue rows",
      () => queueRows(page).count(),
      (count) => count === 2,
    );
    await page.waitForTimeout(400);
    await page.screenshot({ path: name("fila") });
    // Empty the queue before stopping: the drain would start another turn and keep the band up.
    // Wait for Stop, for the reason test 1 records: the band can show before the run draws it.
    await emptyQueue(page);
    await stop(page).waitFor({ state: "visible", timeout: 30_000 });
    await stop(page).click();
    await band(page).waitFor({ state: "hidden", timeout: 30_000 });
    await context.close();
  }
}, 300_000);
