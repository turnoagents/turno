import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.S2_OUT ?? "/tmp/s2";
const BASE = e2eConfig.baseURL;
const CATS = [
  "Documentos",
  "Reuniões",
  "Comunicação",
  "Pesquisa",
  "Desenvolvimento",
  "Conteúdo",
  "Dados",
  "QA",
];
const APPS = [
  "slack",
  "github",
  "notion",
  "gmail",
  "googlecalendar",
  "hubspot",
];

test("S2 habilidades", async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    const c0 = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const p0 = await c0.newPage();
    await signIn(p0, e2eConfig.adminEmail, e2eConfig.adminPassword);
    const session = await (
      await c0.request.get(`${BASE}/api/auth/get-session`)
    ).json();
    const me = session?.user?.id as string;
    const agents = (await (
      await c0.request.get(`${BASE}/api/agents`)
    ).json()) as Array<{ id: string }> | { agents: Array<{ id: string }> };
    const agentId =
      (Array.isArray(agents) ? agents : agents.agents)[0]?.id ?? "x";
    const state = await c0.storageState();
    await c0.close();
    const mk = (n: number, o: object) => ({
      id: `s${n}`,
      slug: `skill-${n}`,
      title: `Habilidade ${n}`,
      summary: `Descreve o que a habilidade ${n} faz e quando um agente deve usá-la, em uma frase comprida que precisa ser cortada na linha.`,
      instructions: "",
      origin: "yours",
      installedBy: null,
      grantedTo: [] as string[],
      tools: [] as string[],
      category: CATS[n % CATS.length],
      license: null,
      sourceUrl: null,
      ownerUserId: null as string | null,
      ...o,
    });
    const synthetic = [
      ...Array.from({ length: 6 }, (_, i) =>
        mk(100 + i, {
          title: [
            "projeto-eletrico",
            "relatorio-semanal",
            "triagem-de-email",
            "brief-de-reuniao",
            "cobranca-gentil",
            "resumo-de-chamado",
          ][i],
          ownerUserId: me,
          origin: "yours",
          tools: i % 2 ? [`${APPS[i]}/tool`] : [],
          category: i === 0 ? "Engenharia" : CATS[i],
          updatedAt: new Date(Date.UTC(2026, 10, 12 - i)).toISOString(),
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        mk(200 + i, {
          title: `Política ${i + 1} da empresa`,
          origin: "company",
          ownerUserId: null,
          tools: i % 2 ? [`${APPS[i]}/tool`] : [],
          updatedAt: new Date(Date.UTC(2026, 9, 28 - i)).toISOString(),
        }),
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        mk(300 + i, {
          title: `Parceiro ${i + 1} — ${CATS[i]}`,
          origin: "catalogue",
          ownerUserId: null,
          grantedTo: [agentId],
          tools: i % 2 ? [`${APPS[i % 6]}/tool`] : [],
        }),
      ),
      ...Array.from({ length: 12 }, (_, i) =>
        mk(400 + i, {
          title: `Catálogo ${i + 1}`,
          origin: "catalogue",
          ownerUserId: null,
          tools: i % 3 === 0 ? [`${APPS[i % 6]}/tool`] : [],
        }),
      ),
    ];
    for (const scheme of ["light", "dark"] as const)
      for (const [w, h] of [
        [1920, 1080],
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
        await ctx.route("**/api/plugins", async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const res = await route.fetch();
          const body = await res.json();
          await route.fulfill({
            response: res,
            json: { ...body, skills: [...body.skills, ...synthetic] },
          });
        });
        const page = await ctx.newPage();
        await page.goto(`${BASE}/skills`, {
          waitUntil: "domcontentloaded",
          timeout: 120000,
        });
        await page.locator("h1").first().waitFor({ timeout: 30000 });
        await page.waitForTimeout(3000);
        await page.screenshot({
          path: `${OUT}/habilidades-minhas-${w}-${scheme}.png`,
        });
        if (w === 1440 && scheme === "light") {
          await page
            .getByRole("button", { name: /Ações para/ })
            .first()
            .hover();
          await page
            .getByRole("button", { name: /Ações para/ })
            .first()
            .click();
          await page.waitForTimeout(500);
          await page.screenshot({
            path: `${OUT}/habilidades-menu-${w}-${scheme}.png`,
          });
          await page.keyboard.press("Escape");
        }
        await page.getByRole("tab", { name: "Descobrir" }).click();
        await page.waitForTimeout(800);
        await page.screenshot({
          path: `${OUT}/habilidades-descobrir-${w}-${scheme}.png`,
        });
        await ctx.close();
      }
    expect(true).toBe(true);
  } finally {
    await browser.close();
  }
}, 900_000);
