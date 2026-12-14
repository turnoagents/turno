import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.S2_OUT ?? "/tmp/s2";
const TAG = process.env.S2_TAG ?? "antes";
const SIZES = (process.env.S2_SIZES ?? "1440x900")
  .split(",")
  .map((s) => s.split("x").map(Number) as [number, number]);
const SCHEMES = (process.env.S2_SCHEMES ?? "light").split(",") as Array<
  "light" | "dark"
>;
const ONLY = process.env.S2_ONLY?.split(",");
const BASE = e2eConfig.baseURL;
const STATIC_PAGES = [
  "/tasks/board",
  "/bots",
  "/routines",
  "/skills",
  "/knowledge/documents",
  "/knowledge/memory",
  "/memory",
  "/capabilities",
  "/connections",
  "/projects",
  "/approvals",
  "/reachability",
  "/responsibilities",
  "/start/first-bot",
];
const SETTINGS_PAGES = [
  "/settings",
  "/settings/notifications",
  "/settings/whatsapp",
  "/settings/ai",
  "/settings/usage",
  "/settings/approvals",
  "/settings/setup",
  "/settings/passwords",
  "/settings/about",
  "/settings/browsers",
  "/settings/learning",
  "/settings/activity",
  "/settings/skills",
  "/settings/credentials",
  "/settings/computer",
  "/admin",
  "/admin/people",
  "/admin/permissions",
  "/admin/identity-providers",
  "/admin/providers",
  "/admin/client-channels",
  "/admin/plugins",
  "/admin/skills",
  "/admin/learning",
  "/admin/approvals",
  "/admin/boundaries",
  "/admin/credentials",
  "/admin/computers",
  "/admin/audit",
  "/admin/usage",
  "/admin/proactive",
  "/admin/playground",
  "/admin/what-if",
];
const keep = (p: string) => !ONLY || ONLY.some((o) => p === o || p.endsWith(o));
const slug = (p: string) =>
  p
    .replace(/^\//, "")
    .replace(/\//g, "-")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")
    .slice(0, 70);

test("S2 levantamento", async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const rows: unknown[] = [];
  const errors: string[] = [];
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
    // Pages whose address holds an id: the first Bot and the first connection the app shows.
    const dctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: state,
    });
    const dpage = await dctx.newPage();
    await dpage.goto(`${BASE}/bots`, { waitUntil: "domcontentloaded" });
    await dpage.waitForTimeout(4000);
    const botHref = await dpage.evaluate(
      () =>
        Array.from(document.querySelectorAll('a[href^="/bots/"]'))
          .map((a) => a.getAttribute("href") as string)
          .find((h) => /^\/bots\/[^/]+$/.test(h)) ?? null,
    );
    await dpage.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
    await dpage.waitForTimeout(4000);
    const connHref = await dpage.evaluate(
      () =>
        Array.from(document.querySelectorAll('a[href^="/connections/"]'))
          .map((a) => a.getAttribute("href") as string)
          .find((h) => /^\/connections\/[^/]+$/.test(h)) ?? null,
    );
    await dctx.close();
    const BOT_TABS = [
      "",
      "/activity",
      "/routines",
      "/knowledge",
      "/memory",
      "/approvals",
      "/access",
      "/setup",
      "/sharing",
      "/reach",
      "/responsibilities",
    ];
    const PAGES = [
      ...STATIC_PAGES,
      ...(botHref ? BOT_TABS.map((t) => botHref + t) : []),
      ...(connHref ? [connHref] : []),
      ...SETTINGS_PAGES,
    ].filter(keep);
    for (const scheme of SCHEMES)
      for (const [w, h] of SIZES) {
        const ctx = await browser.newContext({
          viewport: { width: w, height: h },
          colorScheme: scheme,
          storageState: state,
        });
        await ctx.addInitScript((d: boolean) => {
          localStorage.setItem("openbot.locale", "pt-BR");
          localStorage.setItem("openbot-theme", d ? "dark" : "light");
        }, scheme === "dark");
        for (const path of PAGES) {
          const page = await ctx.newPage();
          page.on("pageerror", (e) =>
            errors.push(`${path} ${w} ${scheme}: ${e}`),
          );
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
            const h1 = document.querySelector("h1") as HTMLElement | null;
            if (!h1) return { missing: true, path: location.pathname };
            const r = h1.getBoundingClientRect(),
              cs = getComputedStyle(h1);
            const hd = h1.closest(
              "[data-slot=page-header]",
            ) as HTMLElement | null;
            const frame = (hd?.parentElement ??
              h1.parentElement?.parentElement) as HTMLElement;
            const fr = frame.getBoundingClientRect();
            const descEl = hd
              ? (hd.children[1] as HTMLElement | undefined)
              : (h1.parentElement?.nextElementSibling as HTMLElement | null);
            const secs = Array.from(
              document.querySelectorAll("section"),
            ).filter((s) => s.getBoundingClientRect().height > 0);
            const gaps: number[] = [];
            for (let i = 1; i < secs.length; i++) {
              const a = secs[i - 1]!.getBoundingClientRect(),
                b = secs[i]!.getBoundingClientRect();
              if (b.top >= a.bottom) gaps.push(Math.round(b.top - a.bottom));
            }
            const variants = new Map<string, number>();
            for (const b of document.querySelectorAll("[data-slot=button]")) {
              const k = `${b.getAttribute("data-variant") ?? "-"}/${b.getAttribute("data-size") ?? "-"}`;
              variants.set(k, (variants.get(k) ?? 0) + 1);
            }
            return {
              path: location.pathname,
              title: h1.textContent?.trim(),
              x: Math.round(r.x),
              y: Math.round(r.y),
              h: Math.round(r.height),
              font: cs.fontSize,
              weight: cs.fontWeight,
              color: cs.color,
              icon: !!h1.querySelector("svg"),
              pageHeader: !!hd,
              desc: !!descEl?.textContent?.trim(),
              descSize: descEl ? getComputedStyle(descEl).fontSize : null,
              frameX: Math.round(fr.x),
              frameW: Math.round(fr.width),
              sections: secs.length,
              gap: gaps.length
                ? gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]
                : null,
              items: document.querySelectorAll("[data-slot=item]").length,
              tables: document.querySelectorAll("table").length,
              cards: document.querySelectorAll("[data-slot=card]").length,
              buttons: Object.fromEntries(variants),
            };
          });
          rows.push({ scheme, w, ...m });
          await page.screenshot({
            path: `${OUT}/${TAG}-${slug(path)}-${w}-${scheme}.png`,
          });
          await page.close();
        }
        await ctx.close();
      }
    writeFileSync(`${OUT}/${TAG}-medidas.json`, JSON.stringify(rows, null, 1));
    writeFileSync(`${OUT}/${TAG}-erros.txt`, `${errors.join("\n")}\n`);
    expect(true).toBe(true);
  } finally {
    await browser.close();
  }
}, 3_000_000);
