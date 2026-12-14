import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/**
 * #403: the chat runtime answers at /api/runtime, and the address it used to answer at still works.
 *
 * The old path is kept for one release because a Mac app already installed calls it. Both go
 * through the same handler, the same session guard and the same CORS, so this reads both rather
 * than trusting the rewrite.
 */
const BASE = e2eConfig.baseURL;

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: e2eConfig.desktop,
  });
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();
  await context.close();
}, 120_000);

afterAll(async () => {
  await browser.close();
});

test("the runtime answers at its own address, and at the one an installed app calls", async () => {
  const context = await browser.newContext({
    baseURL: BASE,
    storageState: adminState,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });

  const read = async (path: string) => {
    const response = await page.request.get(`${BASE}${path}`);
    const body = (await response.json().catch(() => null)) as {
      agents?: unknown;
      version?: unknown;
      mode?: unknown;
    } | null;
    return {
      status: response.status(),
      agents:
        body?.agents && typeof body.agents === "object"
          ? Object.keys(body.agents).sort()
          : null,
      version: body?.version ?? null,
      mode: body?.mode ?? null,
    };
  };

  const current = await read("/api/runtime/info");
  const old = await read("/api/copilotkit/info");

  expect(current.status, "the runtime's own address").toBe(200);
  expect(old.status, "the old address, kept as an alias").toBe(200);
  // The same answer: the same handler, not a second implementation.
  expect(old).toEqual(current);
  expect(current.agents).not.toBeNull();

  /*
   * THE ALIAS IS THE SAME HANDLER, NOT A SECOND DOOR. A RUN HAS TO BE REFUSED WITHOUT A SESSION on
   * both addresses; `/info` answers a capability list with no person in it, and did so on the base
   * too (measured), so it is not the request to hold this to.
   */
  const anonymous = await browser.newContext({ baseURL: BASE });
  const signedOut = await anonymous.newPage();
  for (const path of [
    "/api/runtime/agent/qa-runtime-403/run",
    "/api/copilotkit/agent/qa-runtime-403/run",
  ]) {
    const closed = await signedOut.request.post(`${BASE}${path}`, {
      data: { threadId: "t", runId: "r", messages: [] },
    });
    const denied = closed.status() === 401 || closed.status() === 403;
    expect(denied, `${path} signed out answered ${closed.status()}`).toBe(true);
  }
  await anonymous.close();
  await context.close();
}, 120_000);
