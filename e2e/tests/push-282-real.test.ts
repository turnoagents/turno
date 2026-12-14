/**
 * #282 — the real route, a real browser subscription and a notification, against the Vértice
 * backend. This one is opt-in because it needs a headed Chromium with a persistent profile: Chrome
 * refuses the Push API in incognito and headless has no push service.
 *
 * Run, with the Vértice server worktree:
 *   E2E_REAL_PUSH=1 E2E_SERVER_ROOT=/path/to/vertice-282 \
 *     scripts/verify-e2e.sh push-282-real
 *
 * The push is delivered through Chrome's own ServiceWorker domain after the browser subscribed via
 * the server's `/api/push/web/key`. That proves the real route, the real FCM subscription and the
 * worker's `showNotification`; the server's own sender is covered by Vértice's server tests.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, type Page, chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const REAL = process.env.E2E_REAL_PUSH === "1";
const PROFILE = mkdtempSync(join(tmpdir(), "turno-push-real-"));

let context: BrowserContext | undefined;

afterAll(async () => {
  await context?.close();
  rmSync(PROFILE, { recursive: true, force: true });
});

async function signInPersistent(page: Page): Promise<void> {
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
}

test("the real backend registers this Chrome and a push reaches it", async () => {
  // The suite normally runs headless; this test is explicitly opt-in.
  if (!REAL) return;

  context = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    viewport: e2eConfig.desktop,
    colorScheme: "light",
  });
  await context.grantPermissions(["notifications"], { origin: BASE });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "en");
    localStorage.setItem("openbot.theme", "light");
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await signInPersistent(page);

  await page.goto(`${BASE}/settings/notifications`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByRole("heading", { name: "Alerts on this device", exact: true })
    .waitFor({ state: "visible", timeout: 60_000 });

  // The dev server's main.tsx deliberately does not register the worker; this is the production
  // step, exercised here so the real subscription has somewhere to deliver.
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });

  const subscribed = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/push/web/subscribe") &&
      response.request().method() === "POST",
  );
  await page.getByRole("switch", { name: "Alerts on this device" }).click();
  expect((await subscribed).status()).toBe(201);
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="switch"][aria-label="Alerts on this device"]')
        ?.getAttribute("aria-checked") === "true",
    null,
    { timeout: 30_000 },
  );

  // Ask Chrome to deliver a push through the worker. The URL is the one the server's sender puts
  // in the payload: a reply opens its conversation.
  const cdp = await context.newCDPSession(page);
  const versions: {
    registrationId: string;
    status: string;
  }[] = [];
  cdp.on("ServiceWorker.workerVersionUpdated", (event) => {
    versions.push(...(event as { versions: typeof versions }).versions);
  });
  await cdp.send("ServiceWorker.enable");
  await page.waitForTimeout(600);
  const worker = versions.find((version) => version.status === "activated");
  expect(worker).toBeTruthy();
  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin: new URL(BASE).origin,
    registrationId: worker?.registrationId,
    data: JSON.stringify({
      title: "Nova resposta",
      body: "A Ana terminou o resumo.",
      url: "/channel/real-282",
    }),
  });
  await page.waitForTimeout(1200);
  const notifications = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.getNotifications()).map((notification) => ({
      title: notification.title,
      body: notification.body,
      data: notification.data,
    }));
  });
  expect(notifications).toContainEqual({
    title: "Nova resposta",
    body: "A Ana terminou o resumo.",
    data: { url: "/channel/real-282" },
  });

  // Turning it off removes the browser's subscription and the server's row.
  const removed = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/push/web/subscribe") &&
      response.request().method() === "DELETE",
  );
  await page.getByRole("switch", { name: "Alerts on this device" }).click();
  expect((await removed).status()).toBe(204);
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="switch"][aria-label="Alerts on this device"]')
        ?.getAttribute("aria-checked") === "false",
    null,
    { timeout: 30_000 },
  );
}, 600_000);
