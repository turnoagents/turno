/** Capturas dos Espaços "Ver o trabalho" contra o Figma Espaços 1, 2, 3, 5 e 7 (#743). Atlas, 12/12. NÃO VAI PARA O GIT. */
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

const at = (h: number, m: number) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

test("espaços ver o trabalho", async () => {
  const browser = await chromium.launch();
  const login = await browser.newContext({ baseURL: e2eConfig.baseURL });
  const lp = await login.newPage();
  lp.setDefaultTimeout(20000);
  await signIn(lp, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await lp.request.post(`${e2eConfig.baseURL}/api/me/onboarding`, {
    data: { completed: true },
  });
  const mk = async (name: string, title: string) => {
    const r = await lp.request.post(`${e2eConfig.baseURL}/api/agents`, {
      data: { name, title, roleDescription: title, visibility: "private" },
    });
    return ((await r.json()) as { agent: { id: string } }).agent.id;
  };
  const atlas = await mk("Atlas", "CTO");
  const iris = await mk("Iris", "Frontend & UI/UX");
  const pixel = await mk("Pixel", "Frontend");
  const created = await lp.request.post(`${e2eConfig.baseURL}/api/groups`, {
    data: { agentIds: [atlas, iris, pixel] },
  });
  const createdBody = (await created.json()) as { channel?: { id: string } };
  console.log(
    "GROUP",
    created.status(),
    JSON.stringify(createdBody).slice(0, 300),
    atlas,
    iris,
    pixel,
  );
  const groupId = createdBody.channel!.id;
  const me = (await (
    await lp.request.get(`${e2eConfig.baseURL}/api/me`)
  ).json()) as {
    user: { id: string; email: string };
  };
  const state = await login.storageState();
  await login.close();

  const base = (variant: "work" | "brief") => ({
    bots: [
      { id: atlas, name: "Atlas" },
      { id: iris, name: "Iris" },
      { id: pixel, name: "Pixel" },
    ],
    people: [
      { userId: me.user.id, email: me.user.email, name: null, creator: true },
    ],
    mentionOnly: false,
    working: [
      {
        agentId: variant === "work" ? iris : pixel,
        messageId: "m-run",
        activity:
          variant === "work"
            ? "Revisando o visual da página de preços"
            : "Incluindo o plano anual",
        steps: variant === "work" ? 3 : 2,
        startedAt: at(9, 21),
      },
    ],
    pendingApprovals:
      variant === "work"
        ? [
            {
              approvalId: "ap-1",
              messageId: "m4",
              agentId: pixel,
              ownerUserId: me.user.id,
              ownerName: "Você",
              summary: "Pixel quer publicar precos.html no site",
              canDecide: true,
            },
          ]
        : [],
    messages: [
      {
        id: "m1",
        channelId: groupId,
        ownerUserId: me.user.id,
        agentId: atlas,
        threadId: null,
        text: "Abri o espaço para fecharmos a página de preços. @Iris, você revisa o visual?",
        status: "completed",
        createdAt: at(9, 12),
      },
      ...(variant === "work"
        ? [
            {
              id: "m2",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: iris,
              threadId: null,
              text: "Reviso. Mando as capturas em 1920 e 390, claro e escuro.",
              status: "completed",
              createdAt: at(9, 14),
            },
            {
              id: "m3",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: null,
              threadId: null,
              text: "@Pixel, incluam o plano anual também.",
              status: "completed",
              createdAt: at(9, 16),
            },
            {
              id: "m4",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: pixel,
              threadId: null,
              text: "Feito. Subi a versão com o plano anual.",
              status: "completed",
              createdAt: at(9, 20),
              work: { steps: 9, durationMs: 7 * 60_000 },
            },
            {
              id: "m-run",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: iris,
              threadId: null,
              text: "",
              status: "running",
              createdAt: at(9, 21),
            },
          ]
        : [
            {
              id: "m2",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: iris,
              threadId: null,
              text: "Revisei. Dois ajustes no cabeçalho; as capturas estão nos arquivos do projeto.",
              status: "completed",
              createdAt: at(9, 31),
            },
            {
              id: "m5",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: atlas,
              threadId: null,
              text: "@Pixel, passo a tabela de planos para você.",
              status: "completed",
              createdAt: at(9, 33),
              handoffBrief: {
                to: pixel,
                goal: "Incluir o plano anual na tabela de preços.",
                context:
                  "A Iris revisou o visual; seguir os dois ajustes do cabeçalho.",
                files: ["precos.html", "capturas da Iris em 1440 e 390"],
                doneWhen: "Capturas conferidas; publicar só depois do seu OK.",
              },
            },
            {
              id: "m-run",
              channelId: groupId,
              ownerUserId: me.user.id,
              agentId: pixel,
              threadId: null,
              text: "",
              status: "running",
              createdAt: at(9, 34),
            },
          ]),
    ],
  });
  const panel = {
    messageId: "m4",
    agentId: pixel,
    status: "completed",
    steps: [
      ["Leu precos.html e a prancha", 16],
      ["Editou a tabela de planos", 17],
      ["Rodou o build", 18],
      ["Capturou 1440 e 390", 19],
      ["Pediu para publicar", 20],
      ["Conferiu o celular", 20],
      ["Ajustou o espaçamento", 20],
      ["Rodou o build de novo", 20],
      ["Publicou precos.html", 20],
    ].map(([title, m]) => ({ title, at: at(9, m as number) })),
    answeredAt: at(9, 20),
    durationMs: 7 * 60_000,
    threadLink: "/",
    canOpenThread: true,
  };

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
        let variant: "work" | "brief" = "work";
        await page.route(
          new RegExp(`/api/groups/${groupId}(\\?.*)?$`),
          (route) => route.fulfill({ json: base(variant) }),
        );
        await page.route(
          new RegExp(`/api/groups/${groupId}/(messages|agents)/[^/]+/work`),
          (route) => route.fulfill({ json: panel }),
        );
        const tag = `${width}-${theme === "light" ? "claro" : "escuro"}-${locale === "en" ? "en" : "pt"}`;
        await step(page, `1-espaco-${tag}.png`, async () => {
          await page.goto(`/group/${groupId}`);
          await page.getByTestId("space-work-chip").waitFor();
        });
        await step(page, `2-trabalho-${tag}.png`, async () => {
          await page.getByTestId("space-work-chip").click();
          await page
            .getByTestId(
              width === 390 ? "space-work-sheet" : "space-work-panel",
            )
            .waitFor();
        });
        await step(page, `2b-todos-${tag}.png`, async () => {
          await page
            .getByRole("button", { name: /Mostrar os outros|Show the other/ })
            .click();
        });
        await page.keyboard.press("Escape");
        variant = "brief";
        await step(page, `3-passagem-${tag}.png`, async () => {
          await page.reload();
          await page.getByTestId("space-handoff-brief").waitFor();
        });
        await ctx.close();
      }
  await browser.close();
}, 600000);
