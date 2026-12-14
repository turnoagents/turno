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

const now = Date.now();
const iso = (ms: number) => new Date(now + ms).toISOString();
const H = 3600_000;
const acc = (o: object) => ({
  maskedExternalId: "****5678",
  status: "connected",
  errorCode: null,
  lastErrorAt: null,
  ...o,
});

test("mensagens e senhas", async () => {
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
        await page.route(
          /\/api\/deployment\/capabilities|\/api\/capabilities$/,
          async (route) => {
            const res = await route.fetch();
            const body = await res.json();
            if (JSON.stringify(body).includes("workspaceMode"))
              body.workspaceMode = "company";
            await route.fulfill({ response: res, json: body });
          },
        );
        const me = await (await page.request.get("/api/me"))
          .json()
          .catch(() => ({}));
        const myId = me.user?.id ?? me.id;
        const agents = (await (
          await page.request.get("/api/agents")
        ).json()) as any;
        const list = agents.agents ?? agents;
        const chans =
          ((await (await page.request.get("/api/channels")).json()) as any)
            .channels ?? [];
        const solo = chans.find((c: any) => c.agentIds?.length === 1);
        const agentId = solo?.agentIds[0] ?? list[0]?.id;
        if (!solo)
          console.log("SEM CONVERSA", JSON.stringify(chans).slice(0, 300));
        await page.route(/\/api\/delivery$/, (route) =>
          route.fulfill({
            json: {
              bindings: [
                {
                  id: "b1",
                  transport: "whatsapp",
                  channelId: solo?.id ?? "x",
                  agentId,
                  accountId: "p1",
                  address: "",
                  enabled: true,
                },
              ],
              accounts: [
                acc({
                  id: "p1",
                  transport: "whatsapp",
                  mode: "personal",
                  label: "+55 11 91234-5678",
                }),
              ],
              devices: [],
              deliveries: [],
              available: {
                slack: false,
                teams: false,
                sms: false,
                push: false,
                whatsappPersonal: true,
                whatsappCloud: true,
                telegram: true,
                publicUrl: true,
              },
            },
          }),
        );
        await page.route(/\/api\/delivery\/admin\/accounts/, (route) =>
          route.fulfill({
            json: {
              accounts: [
                acc({
                  id: "c1",
                  transport: "whatsapp_cloud",
                  mode: "company",
                  label: "+55 11 4000-1234",
                  ownerId: myId,
                  agentId,
                  agentName: "Suporte",
                  waLink: "https://wa.me/551140001234",
                }),
                acc({
                  id: "c2",
                  transport: "whatsapp",
                  mode: "company",
                  label: "+55 11 99999-0000",
                  ownerId: myId,
                  agentId,
                  agentName: "Vega",
                  riskAcceptedAt: "2026-11-12T10:00:00Z",
                  riskAcceptedByName: "Ana",
                }),
                acc({
                  id: "c3",
                  transport: "telegram",
                  mode: "company",
                  label: "@suporte_bot",
                  ownerId: myId,
                  agentId,
                  agentName: "Suporte",
                }),
              ],
            },
          }),
        );
        await page.route(/\/api\/delivery\/admin\/failures/, (route) =>
          route.fulfill({
            json: {
              failures: [
                {
                  id: "f1",
                  transport: "whatsapp_cloud",
                  accountId: "c1",
                  accountLabel: "+55 11 4000-1234",
                  contactName: "Paulo Reis",
                  text: "",
                  errorCode: "delivery_window_closed",
                  createdAt: iso(0),
                },
              ],
            },
          }),
        );
        await page.route(/\/api\/delivery\/admin\/clients/, (route) =>
          route.fulfill({
            json: {
              clients: [
                {
                  id: "k1",
                  accountId: "c1",
                  transport: "whatsapp_cloud",
                  accountLabel: "x",
                  contactName: "Marina Costa",
                  lastInboundAt: iso(-60_000),
                  windowEndsAt: iso(6 * H + 60_000),
                },
                {
                  id: "k2",
                  accountId: "c1",
                  transport: "whatsapp_cloud",
                  accountLabel: "x",
                  contactName: "Paulo Reis",
                  lastInboundAt: "2026-11-26T12:00:00Z",
                  windowEndsAt: "2026-11-27T12:00:00Z",
                },
              ],
            },
          }),
        );
        await page.route(/\/api\/passwords$/, (route) =>
          route.fulfill({
            json: {
              passwordManager: true,
              logins: [
                "https://github.com",
                "https://accounts.google.com",
                "https://www.notion.so",
                "https://linear.app",
                "https://slack.com",
                "https://dashboard.stripe.com",
                "https://app.hubspot.com",
                "https://portal.fornecedor.com.br",
                "https://figma.com",
              ].map((origin, i) => ({
                id: `l${i}`,
                origin,
                username: "ana@empresa.com.br",
                createdAt: iso(0),
                updatedAt: iso(0),
                lastUsedAt: null,
              })),
            },
          }),
        );
        await page.route(/\/api\/admin\/credentials$/, (route) =>
          route.fulfill({
            json: {
              credentials: [
                {
                  id: "k1",
                  kind: "connector",
                  provider: "github",
                  keyId: "token-pessoal",
                  metadata: {},
                  revokedAt: null,
                },
                {
                  id: "k2",
                  kind: "model",
                  provider: "openai",
                  keyId: "chave-principal",
                  metadata: {},
                  revokedAt: null,
                },
                {
                  id: "k3",
                  kind: "connector",
                  provider: "slack",
                  keyId: "bot-vendas",
                  metadata: {},
                  revokedAt: iso(0),
                },
              ],
            },
          }),
        );
        await page.route(/\/api\/secrets$/, (route) =>
          route.fulfill({
            json: {
              secrets: [
                {
                  id: "s1",
                  name: "CRM_API_KEY",
                  scope: "all",
                  lastUsedAt: null,
                },
              ],
            },
          }),
        );
        await step(page, `6-voce-${tag}.png`, async () => {
          await page.goto("/connections?tab=messages");
          await page.getByRole("combobox").first().waitFor();
        });
        await step(page, `6b-voce-agentes-${tag}.png`, async () => {
          await page.getByRole("combobox").first().click();
          await page.getByRole("option").first().waitFor();
        });
        await page.keyboard.press("Escape");
        await step(page, `7-empresa-${tag}.png`, async () => {
          await page.goto("/connections?tab=messages&scope=company");
          await page.getByText("Marina Costa").waitFor();
        });
        await step(page, `7b-empresa-detalhes-${tag}.png`, async () => {
          await page
            .getByRole("button", { name: /Ver detalhes|View details/ })
            .click();
        });
        if (width === 1440)
          await step(page, `10b-senhas-${tag}.png`, async () => {
            await page.goto("/connections");
            await page
              .getByRole("button", {
                name: /^(Senhas e chaves|Passwords and keys)$/,
              })
              .filter({ visible: true })
              .first()
              .click();
            await page.getByText("notion.so").waitFor();
          });
        if (width === 1440)
          await step(page, `10-chaves-${tag}.png`, async () => {
            await page.getByRole("tab", { name: /^(Chaves|Keys)$/ }).click();
            await page.getByText("CRM_API_KEY").waitFor();
          });
        await ctx.close();
      }
  await browser.close();
}, 600000);
