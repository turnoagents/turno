/** Capturas da janela "Conectar" contra o Figma Conexões 5/5b/5c (Atlas, 11/12). NÃO VAI PARA O GIT. */
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const SHOTS = process.env.CAPTURES_DIR!;
mkdirSync(SHOTS, { recursive: true });
async function step(page: Page, file: string, act: () => Promise<unknown>) {
  try {
    await act();
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(SHOTS, file) });
  } catch (e) {
    console.log("SKIP", file, String(e).slice(0, 400));
    await page.screenshot({ path: join(SHOTS, `ERR-${file}`) }).catch(() => {});
  }
}

const NAMES = [
  "Atlas",
  "Pixel",
  "Prisma",
  "Sentinel",
  "Vértice",
  "Nexus",
  "Vega",
  "Orion",
  "Ledger",
  "Iris",
  "Lumen",
  "Quartz",
  "Atena",
  "Borealis",
  "Cobalto",
  "Delta",
  "Eco",
  "Fênix",
  "Gaia",
  "Hélio",
  "Ícaro",
  "Índigo",
  "Júpiter",
  "Kairos",
  "Lince",
  "Marte",
  "Netuno",
  "Ômega",
  "Pólux",
  "Quasar",
  "Rubi",
  "Sírius",
  "Titã",
  "Urano",
  "Vênus",
  "Wega",
  "Xisto",
  "Yara",
  "Zênite",
  "Ártemis",
  "Assistente de pesquisa de mercado e concorrência",
  "Bruma",
  "Cometa",
  "Dálio",
  "Esfera",
  "Faro",
  "Granito",
  "Horizonte",
];

test("janela conectar", async () => {
  const browser = await chromium.launch();
  const login = await browser.newContext({ baseURL: e2eConfig.baseURL });
  const lp = await login.newPage();
  lp.setDefaultTimeout(20000);
  await signIn(lp, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await lp.request.post(`${e2eConfig.baseURL}/api/me/onboarding`, {
    data: { completed: true },
  });
  const real = await (
    await lp.request.get(`${e2eConfig.baseURL}/api/agents`)
  ).json();
  const realList = Array.isArray(real) ? real : (real.agents ?? []);
  const state = await login.storageState();
  await login.close();
  for (const count of [6, 48])
    for (const locale of ["pt-BR", "en"] as const)
      for (const width of [1440, 390])
        for (const theme of ["light", "dark"] as const) {
          if (locale === "en" && theme === "dark") continue;
          if (count === 6 && width === 390 && locale === "en") continue;
          if (process.env.W && String(width) !== process.env.W) continue;
          if (
            process.env.ONE &&
            !(
              count === 48 &&
              width === 390 &&
              theme === "light" &&
              locale === "pt-BR"
            )
          )
            continue;
          const ctx = await browser.newContext({
            baseURL: e2eConfig.baseURL,
            storageState: state,
            colorScheme: theme,
            viewport: { width, height: width === 390 ? 844 : 900 },
          });
          await ctx.addInitScript(
            ({ locale, theme }) => {
              localStorage.setItem("openbot.locale", locale);
              localStorage.setItem("openbot.theme", theme);
              window.open = () => null;
            },
            { locale, theme },
          );
          const page = await ctx.newPage();
          page.setDefaultTimeout(10000);
          const tag = `${count}-${width}-${theme === "light" ? "claro" : "escuro"}-${locale === "en" ? "en" : "pt"}`;
          await page.route(/\/api\/agents(\?.*)?$/, async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            const base = realList[0] ?? {};
            const agents = NAMES.slice(0, count).map((name, i) => ({
              ...base,
              id: `fake-${i}`,
              name,
            }));
            await route.fulfill({
              json: Array.isArray(real) ? agents : { ...real, agents },
            });
          });
          await page.route(/\/api\/plugins$/, async (route) => {
            const res = await route.fetch();
            const body = await res.json();
            body.servers = (body.servers ?? []).map((s: { id: string }) => ({
              ...s,
              dynamicClient: true,
            }));
            await route.fulfill({ response: res, json: body });
          });
          await page.route(/\/api\/plugins\/servers\/[^/]+\/connect/, (route) =>
            route.fulfill({
              json: {
                authorizationUrl: "https://linear.app/oauth/authorize?fake=1",
              },
            }),
          );
          await page.goto(`${e2eConfig.baseURL}/connections`, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
          await page.waitForTimeout(2500);
          const open = async () => {
            if (width === 1440) {
              const search = page
                .getByPlaceholder(/Search connections|Buscar conex/)
                .filter({ visible: true })
                .first();
              await search.fill("Linear");
              await page.waitForTimeout(800);
            }
            const byRole = page
              .getByRole("button", {
                name: /^\+?\s*(Connect|Conectar)( Linear| o Linear)?$/,
              })
              .filter({ visible: true })
              .first();
            await byRole.click({ timeout: 4000 }).catch(async () => {
              await page
                .getByText(/^(Connect|Conectar)$/)
                .filter({ visible: true })
                .first()
                .click({ force: true });
            });
            await page.getByTestId("connect-with-agents").waitFor();
          };
          await step(page, `5-todos-${tag}.png`, open);
          await step(page, `5-escolher-${tag}.png`, async () => {
            await page
              .getByRole("radio", { name: /^(Choose|Escolher)$/ })
              .click()
              .catch(async () => {
                await page
                  .getByRole("button", { name: /^(Choose|Escolher)$/ })
                  .click();
              });
            const pills = page.getByTestId("connect-with-agents-pills");
            for (const name of ["Atlas", "Pixel", "Prisma"])
              await pills.getByRole("button", { name, exact: true }).click();
          });
          if (count === 48)
            await step(page, `5c-busca-${tag}.png`, async () => {
              await page.getByLabel(/Search agents|Buscar agentes/).fill("ar");
            });
          await step(page, `5b-esperando-${tag}.png`, async () => {
            if (count === 48)
              await page.getByLabel(/Search agents|Buscar agentes/).fill("");
            await page
              .getByRole("button", { name: /Continue on|Continuar no/ })
              .click();
            await page.getByTestId("connect-with-agents-waiting").waitFor();
          });
          await ctx.close();
        }
  await browser.close();
}, 900_000);
