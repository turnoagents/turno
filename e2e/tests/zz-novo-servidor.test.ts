// Captura da janela "Novo servidor em outro computador" (Figma 491:501503), não commitar.
import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const OUT = process.env.CAPTURES_DIR ?? "/tmp/novo-servidor-shots";
mkdirSync(OUT, { recursive: true });

const STATES: Record<string, object> = {
  "1-esperando": { state: "waiting", secondsLeft: 742 },
  "2-instalando": { state: "installing", step: "installing", secondsLeft: 600 },
  "3-falhou": {
    state: "failed",
    code: "port_in_use",
    message:
      "Porta(s) já em uso: 80. Libere essa(s) porta(s) antes de instalar o Turno.",
    secondsLeft: 500,
  },
  "4-conectado": {
    state: "registered",
    server: {
      id: "srv_1",
      name: "vps-hetzner-01",
      address: "https://vps.example.com",
    },
  },
};

test("novo servidor", async () => {
  const t0 = Date.now();
  const browser = await chromium.launch({ headless: true });
  const login = await browser.newContext({ baseURL: e2eConfig.baseURL });
  const lp = await login.newPage();
  lp.setDefaultTimeout(20000);
  await signIn(lp, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await lp.request.post(`${e2eConfig.baseURL}/api/me/onboarding`, {
    data: { completed: true },
  });
  const storage = await login.storageState();
  await login.close();
  const notes: string[] = [];
  for (const locale of ["pt-BR", "en"] as const)
    for (const width of [1440, 390])
      for (const theme of ["light", "dark"] as const) {
        const ctx = await browser.newContext({
          baseURL: e2eConfig.baseURL,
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
        let current = "1-esperando";
        await page.route(/\/api\/servers\/claims\/[^/?]+$/, (route) =>
          route.fulfill({
            json: {
              expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(),
              ...STATES[current],
            },
          }),
        );
        // Each variant would spend one of the five open commands: the claim itself is simulated too.
        await page.route(/\/api\/servers\/claims$/, (route) =>
          route.fulfill({
            status: 201,
            json: {
              claim: "tc_shot",
              expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(),
              expiresInSeconds: 840,
              command:
                "{ echo TURNO_CLAIM=tc_shot; echo TURNO_ACCOUNT_URL=https://app.turnoagents.com; curl -fsSL https://app.turnoagents.com/install-server.sh; } | sudo bash -s",
              commandForAgent:
                "Install a Turno server on this machine and connect it to the account.",
            },
          }),
        );
        try {
          await page.goto("/servers");
          await page
            .getByRole("button", { name: /Other options|Outras opções/ })
            .first()
            .click();
          await page
            .getByText(
              /New server on another computer|Novo servidor em outro computador/,
            )
            .first()
            .click();
          await page.getByTestId("claim-command").waitFor();
          for (const name of Object.keys(STATES)) {
            current = name;
            await page.waitForTimeout(3600); // one poll
            const dialog = page.locator('[role="dialog"]');
            await dialog.screenshot({ path: join(OUT, `${tag}-${name}.png`) });
            const over = await dialog.evaluate(
              (el) =>
                [...el.querySelectorAll("*")].filter(
                  (n) =>
                    n.children.length === 0 &&
                    n.scrollWidth > n.clientWidth + 1 &&
                    getComputedStyle(n).overflow !== "visible",
                ).length,
            );
            if (over)
              notes.push(`${tag}-${name}: ${over} elemento(s) cortado(s)`);
          }
          await page.screenshot({ path: join(OUT, `${tag}-0-tela.png`) });
        } catch (error) {
          await page
            .screenshot({ path: join(OUT, `${tag}-ERR.png`) })
            .catch(() => {});
          notes.push(`${tag}: ERRO ${String(error).slice(0, 200)}`);
        }
        await ctx.close();
      }
  await browser.close();
  console.log(`TEMPO sequencial: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log("NOTAS:", notes.length ? notes.join(" | ") : "nenhuma");
  if (notes.some((n) => n.includes("ERRO"))) throw new Error(notes.join("\n"));
}, 600_000);
