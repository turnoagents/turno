import { afterAll, beforeAll, expect, test } from "bun:test";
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
 * #224 on the mounted app: typing fast must not move a letter.
 *
 * PromptArea redraws the editor from its `value` prop inside a passive effect when the prop differs
 * from its own latest segments. Keys that arrived before React flushed that effect found a prop one
 * keystroke old, so the newest letter vanished and the caret stayed one place behind — "subindoo",
 * "meib". It showed after about 200 characters, once the editor wrapped and rendering slowed down.
 *
 * Every case types with `delay: 0` into the real composer of a real conversation and compares the
 * whole text. The accent case drives the input method through CDP (`Input.imeSetComposition` then
 * `Input.insertText`), because `flushSync` during a composition is the thing that could break "ç",
 * "ã" and "é" in Portuguese.
 */
const BASE = e2eConfig.baseURL;
const REPEATS = Number(process.env.E2E_COMPOSER_REPEATS ?? "10");

const PLAIN =
  `${"Estou escrevendo uma mensagem bem longa para o agente, sem pausa entre as teclas, para ver se alguma letra some do meio e reaparece no fim do texto. ".repeat(3)}`.slice(
    0,
    300,
  );
const ACCENTS = `${"ação também é útil. ".repeat(15)}`.slice(0, 300);

let browser: Browser;
const contexts: BrowserContext[] = [];
let channelId = "";

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await newContext(1440, 900);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  /*
   * A COMPOSER EXISTS ONLY WITH AN AI ACCOUNT (#560). The box is replaced by "Connect an AI account
   * to chat." when no model can run, so the screen this test types into needs one: the same fake
   * plan the other conversation tests connect. Seeded before the sign-in because that first load
   * warms the actor's catalogue for 30 s; the wait is the server listing it.
   */
  const { accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await waitForFakePlanListed(page, BASE, accountId);
  await page.request.post(`${BASE}/api/me/onboarding`, {
    data: { completed: true },
  });
  const agents = await page.request.get(`${BASE}/api/agents`);
  const body = (await agents.json()) as
    | { id: string }[]
    | { agents: { id: string }[] };
  const agentId = (Array.isArray(body) ? body : body.agents)[0]?.id ?? "";
  expect(agentId).not.toBe("");
  const created = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [agentId], name: null },
  });
  expect(created.ok()).toBe(true);
  channelId =
    ((await created.json()) as { channel?: { id?: string } }).channel?.id ?? "";
  expect(channelId).not.toBe("");
}, 180_000);

afterAll(async () => {
  if (channelId && contexts[0]) {
    const page = contexts[0].pages()[0];
    await page?.request.delete(`${BASE}/api/channels/${channelId}`);
  }
  await browser?.close();
});

async function newContext(width: number, height: number) {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
  });
  contexts.push(context);
  return context;
}

async function openComposer(width: number, height: number) {
  const context = await newContext(width, height);
  // Reuse the signed-in session of the first context.
  await context.addCookies(await contexts[0].cookies());
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/channel/${channelId}`, {
    waitUntil: "domcontentloaded",
  });
  const editor = page.locator('[contenteditable="true"]').last();
  await editor.waitFor();
  return { page, editor };
}

async function clear(page: Page, editor: ReturnType<Page["locator"]>) {
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(50);
}

const text = async (editor: ReturnType<Page["locator"]>) =>
  (await editor.innerText()).replace(/\n$/, "");

for (const [name, width, height] of [
  ["1440", 1440, 900],
  ["390", 390, 844],
] as const) {
  test(`${REPEATS}x 300 characters typed with no pause come out in order (${name})`, async () => {
    const { page, editor } = await openComposer(width, height);
    const failures: string[] = [];
    for (let i = 0; i < REPEATS; i++) {
      await clear(page, editor);
      await page.keyboard.type(PLAIN, { delay: 0 });
      await page.waitForTimeout(150);
      const got = await text(editor);
      if (got !== PLAIN) failures.push(`#${i}: ${got.slice(190, 260)}`);
    }
    expect(failures).toEqual([]);
  }, 180_000);

  test(`${REPEATS}x accents through the input method keep their place (${name})`, async () => {
    const { page, editor } = await openComposer(width, height);
    const cdp = await page.context().newCDPSession(page);
    const failures: string[] = [];
    for (let i = 0; i < REPEATS; i++) {
      await clear(page, editor);
      for (const char of ACCENTS) {
        if (/[çãéú]/.test(char)) {
          await cdp.send("Input.imeSetComposition", {
            text: char,
            selectionStart: 1,
            selectionEnd: 1,
          });
          await cdp.send("Input.insertText", { text: char });
        } else {
          await page.keyboard.type(char, { delay: 0 });
        }
      }
      await page.waitForTimeout(150);
      const got = await text(editor);
      if (got !== ACCENTS) failures.push(`#${i}: ${got.slice(180, 260)}`);
    }
    expect(failures).toEqual([]);
  }, 240_000);
}
