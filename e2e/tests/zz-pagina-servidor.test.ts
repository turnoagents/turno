/** Capturas da página inteira de um servidor personalizado (Figma 479:483355, quadros 11–13b). Atlas, 12/12. NÃO VAI PARA O GIT. */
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
    await page.screenshot({ path: join(SHOTS, file), fullPage: true });
  } catch (e) {
    console.log("SKIP", file, String(e).slice(0, 400));
    await page.screenshot({ path: join(SHOTS, `ERR-${file}`) }).catch(() => {});
  }
}

const SERVER = {
  id: "custom-figma",
  title: "Figma da equipe",
  logo: null,
  vendor: "mcp.figma.com",
  url: "https://mcp.figma.com/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  visibility: "public",
  ownerUserId: null,
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  skippedTools: [],
  addedBy: "admin@example.com",
  dynamicClient: false,
  signIn: false,
  authScheme: null,
  accountMode: null,
  entraScope: null,
  sharedVendorConnected: false,
  sharedOnly: false,
  ownerGrants: "admin",
  ownerGrantsChosen: null,
  tools: [],
  withdrawn: [],
};

test("página do servidor personalizado", async () => {
  const browser = await chromium.launch();
  const login = await browser.newContext({ baseURL: e2eConfig.baseURL });
  const lp = await login.newPage();
  lp.setDefaultTimeout(20000);
  await signIn(lp, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await lp.request.post(`${e2eConfig.baseURL}/api/me/onboarding`, {
    data: { completed: true },
  });
  const state = await login.storageState();
  await login.close();
  for (const locale of ["pt-BR", "en"] as const)
    for (const width of [1440, 390])
      for (const theme of ["light", "dark"] as const) {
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
          },
          { locale, theme },
        );
        const page = await ctx.newPage();
        page.setDefaultTimeout(10000);
        const tag = `${width}-${theme === "light" ? "claro" : "escuro"}-${locale === "en" ? "en" : "pt"}`;
        await page.route(/\/api\/plugins$/, async (route) => {
          const res = await route.fetch();
          const body = await res.json();
          body.servers = [...(body.servers ?? []), SERVER];
          await route.fulfill({ response: res, json: body });
        });
        await step(page, `1-pagina-${tag}.png`, async () => {
          await page.goto("/admin/plugins/custom-figma");
          await page.getByTestId("added-server-delete").waitFor();
        });
        await step(page, `2-so-eu-${tag}.png`, async () => {
          await page
            .getByRole("radio")
            .first()
            .click()
            .catch(async () => {
              await page
                .getByTestId("added-server-audience")
                .getByRole("button")
                .first()
                .click();
            });
        });
        await page.keyboard.press("Escape");
        await step(page, `3-excluir-${tag}.png`, async () => {
          await page
            .getByTestId("added-server-delete")
            .getByRole("button")
            .first()
            .click();
          await page.getByTestId("added-server-delete-who").waitFor();
        });
        await ctx.close();
      }
  await browser.close();
}, 600000);
