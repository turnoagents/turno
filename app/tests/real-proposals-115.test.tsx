import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * THE PROOF IN THE MOUNTED APP (`LEARN-LOOP`, #115, fatia 2), against a REAL server and database.
 *
 * WHAT THE ATLAS ASKED FOR, and what the fixture could not give: a proposal that exists in `skills`
 * with `status = 'pending'`, the settings page read from the real `GET /api/plugins/skills/proposals`,
 * and a photo BEFORE and AFTER pressing Approve. The first version of this screen called a route that
 * did not exist, and a fixture answered anyway — so this run drives the app the server serves.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_SHOTS=<dir> bun test app/tests/real-proposals-115.test.tsx
 *
 * It talks to http://127.0.0.1:5173 (the app) which proxies to http://127.0.0.1:3001 (the server).
 * Both must be running, with a pending row in `skills` for the dev actor.
 */

const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const APP_URL = process.env.OPENBOT_REAL_APP ?? "http://127.0.0.1:5173";

test.skipIf(!asked)(
  "a real pending proposal shows on the settings page, and Approve removes it",
  async () => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium
      .launch({ channel: "chromium" })
      .catch(() => chromium.launch({ channel: "chrome" }));
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      page.on("pageerror", (error) =>
        console.error("PAGEERROR", String(error).slice(0, 200)),
      );
      await page.goto(`${APP_URL}/settings/skills`, { waitUntil: "load" });
      // The page every deployment has, then the proposal the database holds.
      await page
        .getByRole("heading", { name: "Habilidades" })
        .waitFor({ timeout: 30_000 });
      await page.getByText("Relatório semanal").waitFor({ timeout: 30_000 });
      expect(shots).toBeTruthy();
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({
          path: join(shots, "real-antes-de-aprovar.png"),
          fullPage: false,
        });
      }
      // The decision, on the real page, against the real route.
      await page.getByRole("button", { name: "Aprovar" }).first().click();
      // It leaves the pending list once the server publishes it.
      await page.waitForFunction(
        () => !document.body.innerText.includes("Relatório semanal"),
        undefined,
        { timeout: 20_000 },
      );
      await page.screenshot({
        path: join(shots ?? "/tmp", "real-depois-de-aprovar.png"),
        fullPage: false,
      });
    } finally {
      await browser.close();
    }
  },
  180_000,
);
