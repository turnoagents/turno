import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

/** One trail format and no letters where a logo exists: captures of the pages that carry a trail. */
const OUT = process.env.S2_OUT ?? "/tmp/s2d";
const BASE = e2eConfig.baseURL;

test("S2d trilha", async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    const c0 = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await signIn(
      await c0.newPage(),
      e2eConfig.adminEmail,
      e2eConfig.adminPassword,
    );
    const state = await c0.storageState();
    await c0.close();
    const probe = await browser.newContext({ storageState: state });
    const p = await probe.newPage();
    const first = async (list: string, re: RegExp) => {
      await p.goto(`${BASE}${list}`, { waitUntil: "domcontentloaded" });
      await p.waitForTimeout(3500);
      return p.evaluate(
        (source) =>
          Array.from(document.querySelectorAll("a[href]"))
            .map((a) => a.getAttribute("href") as string)
            .find((h) => new RegExp(source).test(h)) ?? null,
        re.source,
      );
    };
    const bot = await first("/bots", /^\/bots\/[^/]+$/);
    const project = await first("/projects", /^\/projects\/[^/]+$/);
    const conn = await first("/connections", /^\/connections\/[^/]+$/);
    await probe.close();
    const pages: Array<[string, string]> = [
      ["agente-acesso", `${bot}/access`],
      ["agente-atividade", `${bot}/activity`],
      ["agente-perfil", `${bot}`],
      ...(project ? ([["projeto", project]] as Array<[string, string]>) : []),
      ["conexao", conn ?? "/connections"],
      ["config-sobre", "/settings/about"],
      ["config-limites", "/settings/approvals"],
    ];
    const rows: unknown[] = [];
    for (const scheme of ["light", "dark"] as const)
      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        const ctx = await browser.newContext({
          viewport: { width: w, height: h },
          colorScheme: scheme,
          storageState: state,
        });
        await ctx.addInitScript((d: boolean) => {
          localStorage.setItem("openbot.locale", "pt-BR");
          localStorage.setItem("openbot-theme", d ? "dark" : "light");
        }, scheme === "dark");
        for (const [name, path] of pages) {
          const page = await ctx.newPage();
          await page
            .goto(`${BASE}${path}`, {
              waitUntil: "domcontentloaded",
              timeout: 120000,
            })
            .catch(() => {});
          await page
            .locator("h1")
            .first()
            .waitFor({ timeout: 20000 })
            .catch(() => {});
          await page.waitForTimeout(2500);
          const m = await page.evaluate(() => {
            const nav = Array.from(
              document.querySelectorAll("[data-slot=page-trail], nav"),
            ).find(
              (n) =>
                n.getAttribute("aria-label") === "Trilha de navegação" ||
                n.getAttribute("aria-label") === "Breadcrumb",
            ) as HTMLElement | undefined;
            const visible = (el: Element) =>
              (el as HTMLElement).getBoundingClientRect().width > 0;
            const h1 = document.querySelector("h1") as HTMLElement | null;
            const r = h1?.getBoundingClientRect();
            return {
              trail: nav
                ? Array.from(nav.children)
                    .filter(visible)
                    .map((c) => c.textContent?.trim() || "›")
                    .join(" ")
                : null,
              slash: nav?.textContent?.includes("/") ?? null,
              h1: h1 ? [Math.round(r!.x), Math.round(r!.y)] : null,
              letterMarks: Array.from(
                document.querySelectorAll("[data-app] [data-slot=item-media]"),
              )
                .filter((e) => /^[A-Z]$/.test(e.textContent?.trim() ?? ""))
                .map((e) => e.closest("[data-app]")?.getAttribute("data-app")),
            };
          });
          rows.push({ name, w, scheme, ...m });
          await page.screenshot({ path: `${OUT}/${name}-${w}-${scheme}.png` });
          await page.close();
        }
        await ctx.close();
      }
    console.log(`ROWS ${JSON.stringify(rows)}`);
    expect(rows.length).toBeGreaterThan(0);
  } finally {
    await browser.close();
  }
}, 900000);
