import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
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
 * #489: a conversation open on two devices, live during the turn.
 *
 * B has the conversation open before A sends. The roster's `busy` tells B that a turn it did not
 * start is going; the hook joins that turn through the same `connectAgent` the mount join uses, so
 * B sees the person's message and Stop while the fake model is still waiting, without a second
 * copy of either. Stop from B reaches the shared run; a reload leaves the same history.
 *
 * The last case is the phone coming back from the background (or a socket that missed the busy
 * event): B is offline while A sends, then returns; the roster refetch is what tells it to join.
 */

const BASE = e2eConfig.baseURL;
const SHOTS =
  process.env.CAPTURES_489 ?? join(import.meta.dir, "../../.e2e-captures/489");

let browser: Browser;
let adminState: Awaited<BrowserContext["storageState"]>;
let channelId = "";
let agentId = "";
let sent = 0;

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
      name: "QA 489",
      roleDescription: "Responda em português.",
      title: "Dois aparelhos",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  agentId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(channel.status()))
    throw new Error(`channel: ${channel.status()}`);
  channelId = ((await channel.json()) as { channel: { id: string } }).channel
    .id;

  const listed = (await (
    await page.request.get(`${BASE}/api/me/model-accounts`)
  ).json()) as { accounts?: Array<{ id: string; provider: string }> };
  const account = listed.accounts?.find(
    (candidate) => candidate.provider === "openai-codex",
  );
  if (!account) throw new Error("the fake plan account is not listed");
  const saved = await page.request.patch(`${BASE}/api/agents/${agentId}`, {
    data: {
      model: { provider: "openai", model: "gpt-6-luna", accountId: account.id },
    },
  });
  if (!saved.ok())
    throw new Error(`the model was not chosen: ${saved.status()}`);
  await context.close();
}, 240_000);

afterAll(async () => {
  await browser.close();
});

async function device() {
  const context = await browser.newContext({
    baseURL: BASE,
    storageState: adminState,
    viewport: e2eConfig.desktop,
  });
  return context;
}

/**
 * A conversation of its own for one test. The suite shares one Bot but not one transcript: the
 * streaming answers repeat the same words, and a locator that matches two of them is strict mode
 * failing for the wrong reason.
 */
async function freshChannel(page: Page) {
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId] },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`fresh channel: ${created.status()}`);
  const body = (await created.json()) as {
    channel: { id: string; threadId: string };
  };
  return body.channel;
}

/** Opens the conversation and waits until its mount join and restore are over. */
async function open(page: Page, id = channelId) {
  await page.goto(`${BASE}/channel/${id}`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator('[data-slot="composer-input"]').waitFor({
    timeout: 60_000,
  });
  await page.waitForTimeout(5_000);
  // The mount join is a busy state of its own; the turn below must be the one that lights Stop.
  await page
    .locator('[data-testid="composer-stop"]')
    .waitFor({ state: "detached", timeout: 30_000 })
    .catch(() => undefined);
}

async function send(page: Page, text: string) {
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 30_000 });
  await box.fill(text, { timeout: 10_000 });
  await page.keyboard.press("Enter");
}

function textOfTurn(index: number) {
  return `Demore 25 segundos e então responda. ${index}`;
}

test("B sees the person's message and Stop within two seconds, and B's Stop interrupts A", async () => {
  sent += 1;
  const text = textOfTurn(sent);
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    // Warm the model path: the first run of a fresh harness resolves the plan and can outlast the
    // two seconds the follow is measured in.
    await send(a, "Responda apenas com a palavra PONG");
    await a.getByText("PONG", { exact: true }).first().waitFor({
      timeout: 30_000,
    });
    await a
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
    await open(b, chat.id);

    const started = Date.now();
    await send(a, text);
    await b.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 15_000,
    });
    const stopAt = Date.now() - started;
    await b.getByText(text, { exact: true }).waitFor({ timeout: 15_000 });
    console.log(JSON.stringify({ stopAt, textAt: Date.now() - started }));
    expect(Date.now() - started).toBeLessThanOrEqual(2_000);
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);

    await b.locator('[data-testid="composer-stop"]').click();
    await a
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
    await b
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
    // A stopped turn never grows a second copy of the person's line.
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(await a.getByText(text, { exact: true }).count()).toBe(1);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 120_000);

test("B opens the conversation after A already sent and still sees the line and Stop", async () => {
  sent += 1;
  const text = textOfTurn(sent);
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    // Warm the model path, as the first case does.
    await send(a, "Responda apenas com a palavra PONG");
    await a.getByText("PONG", { exact: true }).first().waitFor({
      timeout: 30_000,
    });
    await a
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });

    await send(a, text);
    await a.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 15_000,
    });

    // B was not there when the turn started: only the mount join can carry it.
    await b.goto(`${BASE}/channel/${chat.id}`, {
      waitUntil: "domcontentloaded",
    });
    await b.locator('[data-slot="composer-input"]').waitFor({
      timeout: 60_000,
    });
    /*
     * THE BUNDLE LOAD IS NOT THE JOIN (#700). The composer mounts before the page has caught up
     * with the thread; the two-second promise is about the live line arriving once the screen is
     * ready. Wait for the editor to leave its reconnecting state before starting the clock.
     */
    await b.waitForFunction(
      () => {
        const editor = document.querySelector(
          '[data-slot="composer-input"] [role="textbox"]',
        );
        return (
          editor !== null && editor.getAttribute("aria-disabled") !== "true"
        );
      },
      null,
      { timeout: 60_000 },
    );
    const openedAt = Date.now();
    await b.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 30_000,
    });
    const stopAt = Date.now() - openedAt;
    await b.getByText(text, { exact: true }).waitFor({ timeout: 30_000 });
    const textAt = Date.now() - openedAt;
    console.log(JSON.stringify({ case: "opens-after", stopAt, textAt }));
    expect(stopAt).toBeLessThanOrEqual(2_000);
    expect(textAt).toBeLessThanOrEqual(2_000);
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);

    await b.locator('[data-testid="composer-stop"]').click();
    await a
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(await a.getByText(text, { exact: true }).count()).toBe(1);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 120_000);

test("two people send at the same time: B's parked message runs after A's turn", async () => {
  const first = "Demore 10 segundos e então responda. 990";
  const parked = "Demore 2 segundos e então responda. 991";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  b.on("console", (message) => {
    const text = message.text();
    if (text.includes("[489]")) console.log(`B ${text}`);
  });
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, first);
    await b.getByText(first, { exact: true }).waitFor({ timeout: 10_000 });
    await b.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 10_000,
    });
    // The second person sends while the first person's turn is being followed here.
    await send(b, parked);
    /*
     * PARKED OR SENT AT ONCE — the person pressed Enter while the screen still thought the turn was
     * going, and either answer is honest for this flow. What must hold is that the words left the
     * box and are on the screen once; the queue's own state is proved by the refusal test below.
     */
    const box = b.locator('[contenteditable="true"][role="textbox"]').first();
    const clearedBy = Date.now() + 15_000;
    while (Date.now() < clearedBy) {
      if ((await box.innerText().catch(() => "x")).trim() === "") break;
      await b.waitForTimeout(100);
    }
    expect((await box.innerText().catch(() => "x")).trim()).toBe("");
    await b.getByText(parked, { exact: true }).first().waitFor({
      timeout: 15_000,
    });

    // The first turn ends; the parked message has to run next, on its own.
    await a.getByText("Pronto.", { exact: true }).last().waitFor({
      timeout: 30_000,
    });
    {
      const started = Date.now();
      let lag = -1;
      while (Date.now() - started < 15_000) {
        const read = await b.request.get(
          `${BASE}/api/runtime/threads/${encodeURIComponent(chat.threadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
        );
        if (read.ok()) {
          const body = (await read.json()) as { messages?: unknown[] };
          if (JSON.stringify(body.messages ?? []).includes(first)) {
            lag = Date.now() - started;
            break;
          }
        }
        await b.waitForTimeout(100);
      }
      console.log("DIAG thread lag", lag);
    }
    // The queue can blink between a refused attempt and its restore: gone has to mean gone.
    let goneSince = 0;
    const goneBy = Date.now() + 45_000;
    while (Date.now() < goneBy) {
      const queued = await b.locator('[data-testid="queued-message"]').count();
      if (queued === 0) {
        goneSince ||= Date.now();
        if (Date.now() - goneSince >= 1_500) break;
      } else {
        goneSince = 0;
      }
      await b.waitForTimeout(100);
    }
    // A's answer is the first "Pronto."; the parked turn's is the second.
    let answers = 0;
    const answersBy = Date.now() + 45_000;
    while (Date.now() < answersBy) {
      answers = await b.getByText("Pronto.", { exact: true }).count();
      if (answers >= 2) break;
      await b.waitForTimeout(250);
    }
    if (answers < 2) {
      const stored = await b.request.get(
        `${BASE}/api/runtime/threads/${encodeURIComponent(chat.threadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
      );
      const body = stored.ok()
        ? ((await stored.json()) as {
            messages?: Array<{ role?: string; content?: unknown }>;
          })
        : {};
      console.log(
        "DIAG no-answer",
        JSON.stringify({
          answers,
          queued: await b.locator('[data-testid="queued-message"]').count(),
          rows: await b.locator("[data-message-id]").evaluateAll((nodes) =>
            nodes.map((node) => {
              const rect = node.getBoundingClientRect();
              return {
                id: node.getAttribute("data-message-id"),
                text: node.textContent,
                visible:
                  rect.width > 0 &&
                  rect.height > 0 &&
                  getComputedStyle(node).visibility !== "hidden",
                rect: [rect.x, rect.y, rect.width, rect.height],
                parent: node.parentElement?.className ?? "",
              };
            }),
          ),
          errors: await b.locator("[role=alert]").allInnerTexts(),
          stored: (body.messages ?? []).map((message) => message.role),
        }),
      );
    }
    expect(answers).toBe(2);
    const visibleRows = (text: string) =>
      b.locator("[data-message-id]").evaluateAll(
        (nodes, wanted) =>
          nodes.filter((node) => {
            if ((node.textContent ?? "").trim() !== wanted) return false;
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }).length,
        text,
      );
    let parkedCount = 0;
    let firstCount = 0;
    /*
     * A CARRIED PREVIEW CAN OUTLIVE THE REAL ROW BY A RENDER OR TWO. The settled transcript is the
     * state a person reads; this waits for it, bounded, and the numbers below are that state. A
     * duplicate that stays is still a failure.
     */
    const settledBy = Date.now() + 5_000;
    do {
      parkedCount = await visibleRows(parked);
      firstCount = await visibleRows(first);
      if (parkedCount === 1 && firstCount === 1) break;
      await b.waitForTimeout(100);
    } while (Date.now() < settledBy);
    if (parkedCount !== 1 || firstCount !== 1) {
      const stored = await b.request.get(
        `${BASE}/api/runtime/threads/${encodeURIComponent(chat.threadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
      );
      const body = stored.ok()
        ? ((await stored.json()) as {
            messages?: Array<{ role?: string; content?: unknown }>;
          })
        : {};
      console.log(
        "DIAG two-send",
        JSON.stringify({
          parkedCount,
          firstCount,
          rows: await b.locator("[data-message-id]").evaluateAll((nodes) =>
            nodes.map((node) => {
              const rect = node.getBoundingClientRect();
              return {
                id: node.getAttribute("data-message-id"),
                text: node.textContent,
                visible:
                  rect.width > 0 &&
                  rect.height > 0 &&
                  getComputedStyle(node).visibility !== "hidden",
                rect: [rect.x, rect.y, rect.width, rect.height],
                parent: node.parentElement?.className ?? "",
              };
            }),
          ),
          stored: (body.messages ?? []).map((message) => ({
            role: message.role,
            content:
              typeof message.content === "string"
                ? message.content
                : message.content,
          })),
        }),
      );
    }
    expect(parkedCount).toBe(1);
    expect(firstCount).toBe(1);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("a thread still finishing refuses the parked run and the queue tries again", async () => {
  const first = "Demore 12 segundos e então responda. 992";
  const parked = "Demore 2 segundos e então responda. 993";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  let refusals = 0;
  /*
   * THE REFUSAL THE RUNNER SENDS WHEN THE THREAD STILL HAS A RUN, with its own code. It is the
   * same two events `threadBusyEvents` writes, so the client sees exactly the server's shape.
   * Two refusals prove the retry is a loop and not one lucky second chance.
   */
  await contextB.route("**/api/runtime/agent/*/run", async (route) => {
    const body = route.request().postData() ?? "";
    if (body.includes("993") && refusals < 2) {
      refusals += 1;
      const runId = `e2e-busy-${refusals}`;
      const events = [
        { type: "RUN_STARTED", threadId: channelId, runId },
        {
          type: "RUN_ERROR",
          message: "Thread already running",
          code: "THREAD_ALREADY_RUNNING",
        },
      ];
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: events
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      });
      return;
    }
    await route.continue();
  });
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, first);
    await b.getByText(first, { exact: true }).waitFor({ timeout: 10_000 });
    await b.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 10_000,
    });
    await send(b, parked);
    // The park can be one render behind the keypress: the send it raced is refused and handed to
    // the queue. What matters is that it is parked, not that the first frame says so.
    await b
      .locator('[data-testid="queued-message"]')
      .first()
      .waitFor({ timeout: 10_000 });
    expect(await b.getByText(parked, { exact: true }).count()).toBe(1);
    // The first attempts are refused while the thread lets go; the message is not stranded.
    const until = Date.now() + 30_000;
    while (refusals === 0 && Date.now() < until) await b.waitForTimeout(200);
    expect(refusals).toBeGreaterThan(0);
    /*
     * THE QUEUE COMES BACK BETWEEN ATTEMPTS, so "gone" has to mean gone for a while: a single
     * render without the footer is the retry, not the send.
     */
    let goneSince = 0;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const queued = await b.locator('[data-testid="queued-message"]').count();
      if (queued === 0) {
        goneSince ||= Date.now();
        if (Date.now() - goneSince >= 1_500) break;
      } else {
        goneSince = 0;
      }
      await b.waitForTimeout(100);
    }
    expect(await b.locator('[data-testid="queued-message"]').count()).toBe(0);
    expect(refusals).toBe(2);
    // A refused attempt leaves no second copy of the person's line, and it is really stored.
    await b.getByText(parked, { exact: true }).waitFor({ timeout: 10_000 });
    expect(await b.getByText(parked, { exact: true }).count()).toBe(1);
    for (let step = 0; step < 80; step++) {
      const count = await b.getByText(first, { exact: true }).count();
      if (count !== 1) console.log("DIAG refusal count", count, step * 100);
      if (count === 1) break;
      await b.waitForTimeout(100);
    }
    expect(await b.getByText(first, { exact: true }).count()).toBe(1);
    // Really in the thread, once: the queued row is a local preview until the turn stores it.
    const storedUntil = Date.now() + 30_000;
    let stored = 0;
    while (Date.now() < storedUntil) {
      const read = await b.request.get(
        `${BASE}/api/runtime/threads/${encodeURIComponent(chat.threadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
      );
      if (read.ok()) {
        const body = (await read.json()) as { messages?: unknown[] };
        stored = (body.messages ?? []).filter((message) =>
          JSON.stringify(message).includes(parked),
        ).length;
        if (stored > 0) break;
      }
      await b.waitForTimeout(250);
    }
    if (stored !== 1) {
      const read = await b.request.get(
        `${BASE}/api/runtime/threads/${encodeURIComponent(chat.threadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
      );
      const body = read.ok()
        ? ((await read.json()) as { messages?: unknown[] })
        : {};
      console.log("DIAG stored", JSON.stringify(body.messages));
    }
    expect(stored).toBe(1);
    await b.reload({ waitUntil: "domcontentloaded" });
    await b.getByText(parked, { exact: true }).waitFor({ timeout: 60_000 });
    expect(await b.getByText(parked, { exact: true }).count()).toBe(1);
    expect(await b.locator('[data-testid="queued-message"]').count()).toBe(0);
  } finally {
    await contextB.unroute("**/api/runtime/agent/*/run");
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("B answers the approval A's turn is waiting on, and the command reaches the computer", async () => {
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  const asked = await a.request.patch(`${BASE}/api/approvals/preferences`, {
    data: { enabled: true, hostCommands: "ask" },
  });
  expect(asked.ok()).toBe(true);
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, "rode pwd");
    const card = b
      .locator(
        'section[aria-label="Aguardando sua aprovação"], section[aria-label="Waiting for your approval"]',
      )
      .first();
    await card.waitFor({ timeout: 45_000 });
    await card
      .getByRole("button", { name: /Permitir uma vez|Allow once/ })
      .click();
    await card.waitFor({ state: "detached", timeout: 30_000 });
    // The tool result goes back to the model, which answers with the command's output.
    const answer = b.getByText("Resultado do comando:", { exact: false });
    await answer.first().waitFor({ timeout: 45_000 });
    expect((await answer.first().innerText()).length).toBeGreaterThan(0);
    await a
      .getByText("Resultado do comando:", { exact: false })
      .first()
      .waitFor({ timeout: 30_000 });
  } finally {
    await a.request.patch(`${BASE}/api/approvals/preferences`, {
      data: { enabled: false, hostCommands: "ask" },
    });
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("B answers the question A's turn asked, and both see the answer", async () => {
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, "Pergunte qual cidade devo usar.");
    // The question reaches B while it follows A's turn: the drawer above its composer.
    const drawer = b
      .locator(
        'section[aria-label*="esperando sua resposta"], section[aria-label*="waiting on your answer"]',
      )
      .first();
    await drawer.waitFor({ timeout: 60_000 });
    await drawer
      .getByText("Qual cidade devo usar no plano?", { exact: false })
      .waitFor({ timeout: 10_000 });
    // B answers in its own words; the answer is a turn of its own and both screens see the reply.
    await send(b, "Recife");
    await b.getByText("Anotado: Recife.", { exact: true }).waitFor({
      timeout: 90_000,
    });
    await a.getByText("Anotado: Recife.", { exact: true }).waitFor({
      timeout: 90_000,
    });
    await drawer.waitFor({ state: "detached", timeout: 20_000 });
    expect(await b.getByText("Anotado: Recife.", { exact: true }).count()).toBe(
      1,
    );
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("B's 👍 during the followed turn is saved and does not start a turn", async () => {
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  const storedUserRows = async (threadId: string) => {
    const read = await b.request.get(
      `${BASE}/api/runtime/threads/${encodeURIComponent(threadId)}/messages?agentId=${encodeURIComponent(agentId)}`,
    );
    if (!read.ok()) return [] as string[];
    const body = (await read.json()) as {
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    return (body.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) =>
        typeof message.content === "string"
          ? message.content
          : JSON.stringify(message.content),
      );
  };
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    // An answer to react to, already stored before B opens.
    await send(a, "Responda apenas com a palavra PONG");
    await a.getByText("PONG", { exact: true }).first().waitFor({
      timeout: 30_000,
    });
    await a
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
    await open(b, chat.id);

    await send(a, "Demore 12 segundos e então responda. 994");
    await b.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 10_000,
    });
    // 👍 on the stored answer, while A's turn is the one B follows.
    const answer = b.getByText("PONG", { exact: true }).last();
    await answer.hover();
    await b.getByRole("button", { name: "Reagir", exact: true }).click();
    await b.getByRole("button", { name: "Reagir com 👍", exact: true }).click();
    await b
      .getByRole("button", { name: "👍, 1 reações", exact: true })
      .waitFor({ timeout: 15_000 });
    // It is a reaction, not words: no user turn was added while the turn was going.
    expect(
      (await storedUserRows(chat.threadId)).some((row) => row.trim() === "👍"),
    ).toBe(false);

    // The followed turn still ends, and the reaction stays a reaction.
    await b
      .getByText("Pronto.", { exact: true })
      .last()
      .waitFor({ timeout: 30_000 });
    await b
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
    expect(
      (await storedUserRows(chat.threadId)).some((row) => row.trim() === "👍"),
    ).toBe(false);
    await b.reload({ waitUntil: "domcontentloaded" });
    await b
      .getByRole("button", { name: "👍, 1 reações", exact: true })
      .waitFor({ timeout: 60_000 });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("the gateway stream dropping mid-text on B is recovered without a duplicate", async () => {
  const text = "Escreva aos poucos. Queda do stream 995.";
  const full =
    "Primeira parte do texto. Segunda parte chegando. Terceira parte no fim.";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, text);
    await b
      .getByText("Primeira parte do texto.", { exact: false })
      .waitFor({ timeout: 15_000 });
    // The phone loses the network with the stream open: `connect` dies in the middle of the text.
    await contextB.setOffline(true);
    await b.waitForTimeout(1_200);
    await contextB.setOffline(false);
    await b.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("online"));
    });
    // The rest arrives, and the whole answer is one copy of the same words A has.
    await b
      .getByText("Terceira parte no fim.", { exact: false })
      .last()
      .waitFor({ timeout: 30_000 });
    await a
      .getByText("Terceira parte no fim.", { exact: false })
      .last()
      .waitFor({ timeout: 15_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(await b.getByText(full, { exact: true }).count()).toBe(1);
    await b.reload({ waitUntil: "domcontentloaded" });
    await b.getByText(text, { exact: true }).waitFor({ timeout: 60_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(await b.getByText(full, { exact: true }).count()).toBe(1);
  } finally {
    await contextB.setOffline(false).catch(() => undefined);
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("B sees the answer once and the reloaded history is the same", async () => {
  sent += 1;
  const text = textOfTurn(sent);
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, text);

    await b.getByText(text, { exact: true }).waitFor({ timeout: 2_000 });
    // The fake model waits ten seconds; the answer arrives before the turn is over from B's view.
    const answersBefore = await b.getByText("Pronto.", { exact: true }).count();
    await b
      .getByText("Pronto.", { exact: true })
      .nth(answersBefore)
      .waitFor({ timeout: 30_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(await b.getByText("Pronto.", { exact: true }).count()).toBe(
      answersBefore + 1,
    );

    await b.reload({ waitUntil: "domcontentloaded" });
    await b.getByText(text, { exact: true }).waitFor({ timeout: 60_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(await b.getByText("Pronto.", { exact: true }).count()).toBe(
      answersBefore + 1,
    );
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 120_000);

test("B coming back from offline/background catches a turn it missed", async () => {
  sent += 1;
  const text = textOfTurn(sent);
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);

    // The phone is out of sight: its roster socket misses the turn starting.
    await contextB.setOffline(true);
    await send(a, text);
    await a.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 20_000,
    });
    await b.waitForTimeout(1_000);

    await contextB.setOffline(false);
    // Coming back: the hook refetches the roster and joins the turn that is still going.
    await b.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
    });
    await b.getByText(text, { exact: true }).waitFor({ timeout: 12_000 });
    await b.locator('[data-testid="composer-stop"]').waitFor({
      timeout: 12_000,
    });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);

    await b.locator('[data-testid="composer-stop"]').click();
    await a
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 20_000 });
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 120_000);

test("the answer arrives in pieces on B, survives the tab losing sight of it, and matches A", async () => {
  const text = "Escreva aos poucos, por favor.";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, text);

    await b
      .getByText("Primeira parte do texto.", { exact: false })
      .waitFor({ timeout: 15_000 });
    // Leaving and coming back while the text is growing must neither restart nor repeat it.
    for (let turn = 0; turn < 3; turn++) {
      await b.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pageshow"));
      });
      await b.waitForTimeout(150);
    }
    await b
      .getByText("Segunda parte chegando.", { exact: false })
      .waitFor({ timeout: 15_000 });
    await b
      .getByText("Terceira parte no fim.", { exact: false })
      .waitFor({ timeout: 15_000 });
    await a
      .getByText("Terceira parte no fim.", { exact: false })
      .waitFor({ timeout: 15_000 });

    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(
      await b
        .getByText(
          "Primeira parte do texto. Segunda parte chegando. Terceira parte no fim.",
          { exact: true },
        )
        .count(),
    ).toBe(1);

    await b.reload({ waitUntil: "domcontentloaded" });
    await b.getByText(text, { exact: true }).waitFor({ timeout: 60_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
    expect(
      await b
        .getByText(
          "Primeira parte do texto. Segunda parte chegando. Terceira parte no fim.",
          { exact: true },
        )
        .count(),
    ).toBe(1);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("a failed turn leaves no duplicate and no Stop behind on B", async () => {
  const text = "Falhe agora, por favor.";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, text);
    await b.getByText(text, { exact: true }).waitFor({ timeout: 5_000 });
    await b
      .locator('[data-testid="composer-stop"]')
      .waitFor({ state: "detached", timeout: 25_000 });
    expect(
      await b.getByText(text, { exact: true }).count(),
    ).toBeLessThanOrEqual(1);
    expect(await b.locator('[data-testid="composer-stop"]').count()).toBe(0);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 120_000);

test("leaving and coming back to the conversation mid-turn keeps one line and the growing answer", async () => {
  const text = "Escreva aos poucos. Troca de conversa.";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    await send(a, text);
    await b
      .getByText("Primeira parte do texto.", { exact: false })
      .waitFor({ timeout: 15_000 });

    await b.goto(`${BASE}/bots`, { waitUntil: "domcontentloaded" });
    await b.waitForTimeout(500);
    await b.goto(`${BASE}/channel/${chat.id}`, {
      waitUntil: "domcontentloaded",
    });
    await b.getByText(text, { exact: true }).waitFor({ timeout: 20_000 });
    await b
      .getByText("Terceira parte no fim.", { exact: false })
      .last()
      .waitFor({ timeout: 20_000 });
    expect(await b.getByText(text, { exact: true }).count()).toBe(1);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test("ten rounds with the runtime delayed 0/1/3/8 s and B under 6x CPU stay green and bounded", async () => {
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  let delay = 0;
  let joins = 0;
  await contextB.route("**/api/runtime**", async (route) => {
    if (route.request().method() === "POST") joins += 1;
    if (delay > 0) await new Promise((done) => setTimeout(done, delay));
    await route.continue();
  });
  const cdp = await contextB.newCDPSession(b);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  const delays = [0, 1_000, 3_000, 8_000, 0, 3_000, 8_000, 1_000, 0, 3_000];
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    for (let round = 0; round < delays.length; round++) {
      delay = delays[round] ?? 0;
      const text = `Escreva aos poucos. Rodada ${round + 1}.`;
      const joinsBefore = joins;
      await send(a, text);
      await b.getByText(text, { exact: true }).waitFor({ timeout: 25_000 });
      await b
        .getByText("Terceira parte no fim.", { exact: false })
        .nth(round)
        .waitFor({ timeout: 25_000 });
      expect(await b.getByText(text, { exact: true }).count()).toBe(1);
      // The bounded retry list, plus the thread read, never turns into a loop.
      expect(joins - joinsBefore).toBeLessThanOrEqual(9);
    }
  } finally {
    await cdp
      .send("Emulation.setCPUThrottlingRate", { rate: 1 })
      .catch(() => undefined);
    await contextA.close();
    await contextB.close();
  }
}, 400_000);

test("the person's line is never visible twice at any moment of the followed turn", async () => {
  const first = "Demore 10 segundos e então responda. 994";
  const parked = "Demore 2 segundos e então responda. 995";
  const contextA = await device();
  const contextB = await device();
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  try {
    const chat = await freshChannel(a);
    await open(a, chat.id);
    await open(b, chat.id);
    /*
     * THE REVIEW ASKS FOR THE TURN, NOT ONLY FOR ITS END (#489 P2). The earlier counts read the
     * settled screen, which is why a flash could pass. This samples the visible text every 40 ms
     * from before A sends until both answers are in: any sample with two copies is a failure.
     */
    await send(a, first);
    await b.getByText(first, { exact: true }).waitFor({ timeout: 15_000 });
    /*
     * FROM HERE, ONE ROW IS THE ONLY HONEST NUMBER (#489 P2): zero is the line missing when the
     * real copy leaves in a replay, two is the carried row beside it. The sampler covers the whole
     * followed turn, not only the settled screen.
     */
    let sampling = true;
    const peaks: number[] = [];
    const sampler = (async () => {
      while (sampling) {
        const count = await b
          .getByText(first, { exact: true })
          .filter({ visible: true })
          .count()
          .catch(() => 0);
        peaks.push(count);
        await b.waitForTimeout(40).catch(() => undefined);
      }
    })();
    try {
      await b
        .locator('[data-testid="composer-stop"]')
        .waitFor({ timeout: 15_000 });
      await send(b, parked);
      await a
        .getByText("Pronto.", { exact: true })
        .last()
        .waitFor({ timeout: 30_000 });
      await b
        .getByText("Pronto.", { exact: true })
        .last()
        .waitFor({ timeout: 30_000 });
      // The parked turn's own answer, and the preview's timeout, inside the sample window.
      await b.waitForTimeout(2_500);
    } finally {
      sampling = false;
      await sampler;
    }
    const min = Math.min(...peaks);
    const max = Math.max(...peaks);
    console.log(
      "DIAG sampling",
      JSON.stringify({ max, min, samples: peaks.length }),
    );
    expect(peaks.length).toBeGreaterThan(20);
    expect(min).toBe(1);
    expect(max).toBe(1);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}, 180_000);

test.skipIf(!process.env.CAPTURES_489)(
  "#489: the second device in the middle of the turn, 390 and 1440, light/dark pt/en",
  async () => {
    mkdirSync(SHOTS, { recursive: true });
    const contextA = await device();
    const a = await contextA.newPage();
    try {
      for (const width of [390, 1440] as const) {
        for (const theme of ["light", "dark"] as const) {
          for (const locale of ["pt-BR", "en"] as const) {
            const contextB = await browser.newContext({
              baseURL: BASE,
              colorScheme: theme,
              locale,
              storageState: adminState,
              viewport: { height: width === 390 ? 844 : 900, width },
            });
            await contextB.addInitScript(
              (value: { locale: string; theme: string }) => {
                localStorage.setItem("openbot.locale", value.locale);
                localStorage.setItem("openbot-theme", value.theme);
              },
              { locale, theme },
            );
            const b = await contextB.newPage();
            try {
              const created = await a.request.post(`${BASE}/api/channels`, {
                data: { agentIds: [agentId] },
              });
              if (![200, 201].includes(created.status()))
                throw new Error(`capture channel: ${created.status()}`);
              const id = ((await created.json()) as { channel: { id: string } })
                .channel.id;
              await open(a, id);
              await open(b, id);
              sent += 1;
              const text = textOfTurn(sent);
              await send(a, text);
              await b.getByText(text, { exact: true }).waitFor({
                timeout: 15_000,
              });
              await b.locator('[data-testid="composer-stop"]').waitFor({
                timeout: 15_000,
              });
              await b.waitForTimeout(700);
              await b.screenshot({
                path: join(
                  SHOTS,
                  `489-segundo-aparelho-${width}-${theme === "dark" ? "escuro" : "claro"}-${locale === "pt-BR" ? "pt" : "en"}.png`,
                ),
              });
              await a.locator('[data-testid="composer-stop"]').click();
              await a
                .locator('[data-testid="composer-stop"]')
                .waitFor({ state: "detached", timeout: 20_000 });
            } finally {
              await contextB.close();
            }
          }
        }
      }
    } finally {
      await contextA.close();
    }
  },
  300_000,
);
