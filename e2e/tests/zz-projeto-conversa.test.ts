// Captura do "Projeto na conversa" (#746, Figma Conversa 4 e 5), não commitar.
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.CAPTURES_DIR ?? "/tmp/projeto-conversa-shots";
mkdirSync(OUT, { recursive: true });
const BASE = e2eConfig.baseURL;

async function send(page: Page, path: string, data: object) {
  const res = await page.request.post(`${BASE}${path}`, { data });
  if (!res.ok()) throw new Error(`${path} ${res.status()} ${await res.text()}`);
  return res.json();
}

test("projeto na conversa", async () => {
  const browser = await chromium.launch({ headless: true });
  const login = await browser.newContext({ baseURL: BASE });
  const lp = await login.newPage();
  lp.setDefaultTimeout(20000);
  await signIn(lp, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await send(lp, "/api/me/onboarding", { completed: true });
  const { agent } = await send(lp, "/api/agents", {
    name: "Vega",
    title: "Comercial",
    roleDescription: "Propostas e clientes.",
    visibility: "private",
  });
  for (const name of [
    "Clínica Bem-Estar",
    "Ponte Norte",
    "Site novo",
    "Viagem para Lisboa",
  ])
    await send(lp, "/api/projects", { name, agentIds: [agent.id] });
  const { channel } = await send(lp, "/api/channels", { agentIds: [agent.id] });
  const storage = await login.storageState();
  await login.close();
  const notes: string[] = [];
  for (const locale of ["pt-BR", "en"] as const)
    for (const width of [1440, 390])
      for (const theme of ["light", "dark"] as const) {
        const ctx = await browser.newContext({
          baseURL: BASE,
          storageState: storage,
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
        page.setDefaultTimeout(20000);
        const tag = `${width}-${theme === "light" ? "claro" : "escuro"}-${locale === "en" ? "en" : "pt"}`;
        const shot = async (name: string) => {
          await page.waitForTimeout(700);
          await page.screenshot({ path: join(OUT, `${tag}-${name}.png`) });
        };
        try {
          await page.request.delete(
            `${BASE}/api/channels/${channel.id}/project`,
          );
          await page.goto(`/channel/${channel.id}`);
          await page.waitForLoadState("networkidle").catch(() => {});
          const name = /Projeto desta conversa|Project for this conversation/;
          if (width === 1440) {
            await page.getByRole("button", { name }).first().waitFor();
            await shot("1-barra");
            await page.getByRole("button", { name }).first().click();
            await page.getByTestId("conversation-project-list").waitFor();
            await shot("2-escolher");
            await page
              .getByTestId("conversation-project-option")
              .first()
              .click();
            await page.getByTestId("conversation-project-chip").waitFor();
            await shot("3-ligado");
          } else {
            await page
              .getByRole("button", {
                name: /Mais opções da mensagem|More message options/,
              })
              .click();
            await shot("1-menu");
            await page.getByRole("button", { name }).first().click();
            await page.getByTestId("conversation-project-list").waitFor();
            await shot("2-folha");
            await page
              .getByTestId("conversation-project-option")
              .first()
              .click();
            await page.keyboard.press("Escape");
            await page
              .getByTestId("conversation-project-chip-mobile")
              .waitFor();
            await shot("3-ligado");
          }
        } catch (error) {
          await page
            .screenshot({ path: join(OUT, `${tag}-ERR.png`) })
            .catch(() => {});
          notes.push(`${tag}: ERRO ${String(error).slice(0, 240)}`);
        }
        await ctx.close();
      }
  await browser.close();
  console.log("NOTAS:", notes.length ? notes.join(" | ") : "nenhuma");
  if (notes.length) throw new Error(notes.join("\n"));
}, 600_000);
