/** Movimento da coluna (Figma 165:378585, 150:317312). Atlas. NÃO VAI PARA O GIT. */
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
const SHOTS = process.env.CAPTURES_DIR!;
mkdirSync(SHOTS, { recursive: true });
const B = e2eConfig.baseURL;
const sample = (page: Page, ms: number) =>
  page.evaluate(
    (ms) =>
      new Promise<string[]>((ok) => {
        const t0 = performance.now();
        const out: string[] = [];
        const f = () => {
          const t = performance.now() - t0;
          const m = document.querySelector(
            '[data-slot="detail-page"]',
          ) as HTMLElement | null;
          const p = document.querySelector('[data-slot="detail-pane"]')
            ?.parentElement as HTMLElement | null;
          out.push(
            [
              Math.round(t),
              m && Math.round(m.getBoundingClientRect().width),
              m && Number(getComputedStyle(m).opacity).toFixed(2),
              p && Math.round(p.getBoundingClientRect().left),
              p && Number(getComputedStyle(p).opacity).toFixed(2),
              document.documentElement.scrollWidth,
            ].join(" "),
          );
          if (t < ms) requestAnimationFrame(f);
          else ok(out.filter((_, i) => i % 3 === 0));
        };
        requestAnimationFrame(f);
      }),
    ms,
  );
test("movimento", async () => {
  const browser = await chromium.launch();
  const c = await browser.newContext({
    baseURL: B,
    viewport: { width: 1440, height: 900 },
    locale: "pt-BR",
  });
  const page = await c.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await page.request.post(`${B}/api/me/onboarding`, {
    data: { completed: true },
  });
  for (const t of ["Revisar a proposta", "Escrever o FAQ", "Publicar a beta"])
    await page.request.post(`${B}/api/board/items`, {
      data: { title: t, status: "todo", projectId: null, assignee: null },
    });
  const run = async (
    name: string,
    url: string,
    open: () => Promise<unknown>,
  ) => {
    try {
      await page.goto(`${B}${url}`);
      await page.waitForTimeout(2500);
      const s = sample(page, 900);
      await open();
      console.log(name, "ABRE\n" + (await s).join("\n"));
      await page.screenshot({ path: join(SHOTS, `${name}-aberto.png`) });
      const z = sample(page, 700);
      await page
        .locator('[data-slot="detail-pane-header"] button')
        .last()
        .click();
      console.log(name, "FECHA\n" + (await z).join("\n"));
      await page.screenshot({ path: join(SHOTS, `${name}-fechado.png`) });
    } catch (e) {
      console.log("ERR", name, String(e).slice(0, 300));
      await page.screenshot({ path: join(SHOTS, `ERR-${name}.png`) });
    }
  };
  await run("tarefas", "/tasks", () =>
    page.getByText("Revisar a proposta").first().click(),
  );
  await run("rotinas", "/routines", () =>
    page
      .getByRole("button", { name: /Nova rotina|New routine/ })
      .first()
      .click(),
  );
  await run("calendario", "/calendar", () =>
    page
      .getByRole("button", { name: /Nova rotina|New routine/ })
      .first()
      .click(),
  );
  await run("conexoes", "/connections", () =>
    page.getByText("Gmail").first().click(),
  );
  await browser.close();
}, 240_000);
