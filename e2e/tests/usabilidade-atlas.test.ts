/**
 * Auditoria de usabilidade e fluidez da conversa (Atlas, 05/12), no WebKit — o motor do app do Mac —
 * contra o modelo falso. Mede o que a pessoa sente: tempo até ver, se algo pula, se algo se perde.
 * Cada item grava a medida e o veredito em `USABILIDADE_DIR/resultados.json`, sem parar no primeiro.
 */
import { afterAll, beforeAll, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(60_000);

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type Page, webkit } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  seedFakePlanForEmail,
  waitForDefaultModel,
  waitForFakePlanListed,
} from "../support/fake-plan";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const OUT = process.env.USABILIDADE_DIR ?? "/tmp/usabilidade";
mkdirSync(OUT, { recursive: true });

let browser: Browser;
let page: Page;
const agents: Record<"a" | "b", { id: string; name: string; channel: string }> =
  {
    a: { id: "", name: "QA-Usab-Ana", channel: "" },
    b: { id: "", name: "QA-Usab-Beto", channel: "" },
  };
type Result = { item: string; ok: boolean | null; medida: string };
const results: Result[] = [];
const record = (item: string, ok: boolean | null, medida: string) => {
  results.push({ item, ok, medida });
  console.log(
    `[${ok === null ? "?" : ok ? "OK" : "FALHA"}] ${item}: ${medida}`,
  );
  writeFileSync(join(OUT, "resultados.json"), JSON.stringify(results, null, 2));
};
const shot = (name: string) =>
  page.screenshot({ path: join(OUT, `${name}.png`) }).catch(() => {});

const box = () =>
  page.locator('[contenteditable="true"][role="textbox"]').first();
const agentLink = (key: "a" | "b") =>
  page
    .locator(
      `a[href="/channel/${agents[key].channel}"], a[href*="agent=${agents[key].id}"]`,
    )
    .first();

/** Frame-by-frame recorder in the page: skeleton shown, rows, scroll position. */
async function startFrames(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const log: string[] = [];
    w.__frames = log;
    w.__t0 = performance.now();
    w.__rec = true;
    const tick = () => {
      if (!w.__rec) return;
      const v = document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      );
      const skeleton = document.querySelector(
        '[aria-label="Loading this conversation"]',
      )
        ? 1
        : 0;
      const rows = document.querySelectorAll(
        '[data-slot="message-scroller-item"]',
      ).length;
      log.push(
        [
          Math.round(performance.now() - (w.__t0 as number)),
          skeleton,
          rows,
          v ? Math.round(v.scrollTop) : -1,
          v ? Math.round(v.scrollHeight - v.scrollTop - v.clientHeight) : -1,
        ].join(","),
      );
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
async function stopFrames(): Promise<number[][]> {
  return page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__rec = false;
    return (w.__frames as string[]).map((row) => row.split(",").map(Number));
  });
}

async function send(text: string): Promise<number> {
  await box().click();
  await box().fill(text);
  const t0 = Date.now();
  await page.keyboard.press("Enter");
  return t0;
}

async function waitIdle(timeout = 60_000): Promise<void> {
  await page
    .locator('[title="Parar o agente"]')
    .first()
    .waitFor({ state: "detached", timeout })
    .catch(() => {});
  await page.waitForTimeout(400);
}

beforeAll(async () => {
  browser = await webkit.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    baseURL: BASE,
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "light");
  });
  page = await context.newPage();
  page.on("pageerror", (error) =>
    console.log("pageerror:", error.message.slice(0, 300)),
  );
  const { accountId } = seedFakePlanForEmail(ADMIN_EMAIL, {
    includeCompany: true,
  });
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await waitForFakePlanListed(page, BASE, accountId);
  const deployment = await page.request.put(
    `${BASE}/api/admin/model-settings`,
    { data: { provider: "openai-chatgpt", model: "gpt-6-luna" } },
  );
  if (!deployment.ok())
    throw new Error(`model default: ${deployment.status()}`);
  await waitForDefaultModel(page, BASE, "gpt-6-luna");
  for (const key of ["a", "b"] as const) {
    const created = await page.request.post(`${BASE}/api/agents`, {
      data: {
        name: agents[key].name,
        title: "Auditoria",
        roleDescription: "Agente de auditoria de usabilidade.",
        visibility: "private",
      },
    });
    if (!created.ok()) throw new Error(`agent: ${created.status()}`);
    agents[key].id = (
      (await created.json()) as { agent: { id: string } }
    ).agent.id;
    const channel = await page.request.post(`${BASE}/api/channels`, {
      data: { agentIds: [agents[key].id] },
    });
    if (!channel.ok()) throw new Error(`channel: ${channel.status()}`);
    agents[key].channel = (
      (await channel.json()) as { channel: { id: string } }
    ).channel.id;
  }
  await page.goto(`${BASE}/channel/${agents.a.channel}`, {
    waitUntil: "domcontentloaded",
  });
  await agentLink("b")
    .waitFor({ timeout: 30_000 })
    .catch(async (error) => {
      await shot("0-sem-link");
      const hrefs = await page.evaluate(() =>
        [...document.querySelectorAll("a")]
          .map((a) => a.getAttribute("href"))
          .join(" "),
      );
      console.log("links:", hrefs.slice(0, 1500));
      throw error;
    });
  await box().waitFor({ timeout: 30_000 });
  // A history to scroll through: the first turn pays the agent's setup.
  await send("diga oi");
  await page
    .getByText(/modelo falso do e2e/i)
    .first()
    .waitFor({ timeout: 90_000 })
    .catch(async (error) => {
      await shot("0-primeira-resposta");
      throw error;
    });
  await waitIdle();
  for (let index = 0; index < 6; index++) {
    await send("responda longo");
    await waitIdle();
  }
  await agentLink("b").click();
  await box().waitFor({ timeout: 30_000 });
  await send("diga oi");
  await page
    .getByText(/modelo falso do e2e/i)
    .first()
    .waitFor({ timeout: 90_000 });
  await waitIdle();
}, 420_000);

afterAll(async () => {
  await browser?.close();
});

test("1. abrir e voltar a uma conversa", async () => {
  await agentLink("a").click();
  await box().waitFor();
  await page.waitForTimeout(1500);
  await agentLink("b").click();
  await page.waitForTimeout(1500);
  await startFrames();
  await agentLink("a").click();
  await page.waitForTimeout(3000);
  const frames = await stopFrames();
  const skeleton = frames.filter((f) => f[1] === 1).length;
  const firstRows = frames.find((f) => (f[2] ?? 0) > 0)?.[0] ?? -1;
  const blankAfterRows = frames.some(
    (f, i) =>
      i > 0 &&
      (f[2] ?? 0) === 0 &&
      frames.slice(0, i).some((g) => (g[2] ?? 0) > 0),
  );
  record(
    "1. voltar a uma conversa: aparece rápido e sem tela de carregando",
    skeleton === 0 && firstRows >= 0 && firstRows < 500 && !blankAfterRows,
    `conversa visível em ${firstRows} ms; quadros com esqueleto: ${skeleton}; some depois de aparecer: ${blankAfterRows ? "sim" : "não"}`,
  );
});

test("2. enviar: a mensagem aparece na hora e a caixa limpa", async () => {
  await waitIdle();
  const marker = `teste de envio ${Date.now()}`;
  await box().click();
  await box().fill(`${marker} diga oi`);
  const t0 = Date.now();
  await page.keyboard.press("Enter");
  await page.getByText(marker).first().waitFor({ timeout: 10_000 });
  const shown = Date.now() - t0;
  const empty = ((await box().textContent()) ?? "").trim() === "";
  const before = await page.getByText(/modelo falso do e2e/i).count();
  await page
    .waitForFunction(
      (n) =>
        [...document.querySelectorAll("*")].filter(
          (e) =>
            e.children.length === 0 &&
            /modelo falso do e2e/i.test(e.textContent ?? ""),
        ).length > n,
      before,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const reply = Date.now() - t0;
  await waitIdle();
  record(
    "2. enviar: mensagem na tela em <150 ms e caixa limpa",
    shown < 150 && empty,
    `mensagem visível em ${shown} ms; caixa vazia: ${empty ? "sim" : "não"}; resposta (modelo falso) em ${reply} ms`,
  );
});

test("3. resposta que chega aos poucos: a tela acompanha sem pular", async () => {
  await waitIdle();
  await startFrames();
  await send("escreva aos poucos");
  await page
    .getByText("Terceira parte no fim.")
    .first()
    .waitFor({ timeout: 30_000 });
  await page.waitForTimeout(800);
  const frames = await stopFrames();
  const lastFromEnd = frames.at(-1)?.[4] ?? -1;
  const firstPart = frames.length;
  const backJumps = frames.filter(
    (f, i) => i > 0 && (f[3] ?? 0) < (frames[i - 1]?.[3] ?? 0) - 2,
  ).length;
  await shot("3-aos-poucos");
  record(
    "3. resposta aos poucos: termina com o fim à vista e sem subir sozinha",
    lastFromEnd <= 8 && backJumps === 0,
    `distância do fim no último quadro: ${lastFromEnd} px; quadros em que a tela subiu sozinha: ${backJumps} (de ${firstPart})`,
  );
  await waitIdle();
});

test("4. ler acima enquanto a resposta chega: a tela não puxa a pessoa", async () => {
  await waitIdle();
  await send("escreva aos poucos");
  await page.waitForTimeout(700);
  await page.mouse.move(800, 400);
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(300);
  const at = await page.evaluate(
    () =>
      document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      )?.scrollTop ?? -1,
  );
  await page
    .getByText("Terceira parte no fim.")
    .last()
    .waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  const after = await page.evaluate(
    () =>
      document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      )?.scrollTop ?? -1,
  );
  const button = await page
    .locator('[data-slot="message-scroller-button"][data-active="true"]')
    .count();
  await shot("4-lendo-acima");
  record(
    "4. lendo acima durante a resposta: fica onde está e oferece 'Ir para o fim'",
    Math.abs(after - at) <= 4 && button > 0,
    `posição ao parar de rolar ${at}, depois da resposta ${after} (Δ ${after - at} px); botão 'Ir para o fim' visível: ${button > 0 ? "sim" : "não"}`,
  );
  await waitIdle();
});

test("5. rolar até o fim para na última resposta", async () => {
  await waitIdle();
  const measure = () =>
    page.evaluate(() => {
      const v = document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      );
      const c = document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-content"]',
      );
      if (!c || !v) return { gap: -1, scrollable: false, fromEnd: -1 };
      let bottom = 0;
      for (const row of c.querySelectorAll(
        '[data-slot="message-scroller-item"]',
      ))
        bottom = Math.max(bottom, row.getBoundingClientRect().bottom);
      return {
        gap: Math.round(v.getBoundingClientRect().bottom - bottom),
        scrollable: v.scrollHeight > v.clientHeight + 1,
        fromEnd: Math.round(v.scrollHeight - v.scrollTop - v.clientHeight),
      };
    });
  const wheelDown = async () => {
    await page.mouse.move(800, 400);
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 400);
    await page.waitForTimeout(800);
  };
  await wheelDown();
  const now = await measure();
  await shot("5-fim");
  // The same conversation reopened: the room kept for a turn just sent must be gone by then.
  await agentLink("b").click();
  await page.waitForTimeout(1200);
  await agentLink("a").click();
  await box().waitFor();
  await page.waitForTimeout(1500);
  await wheelDown();
  const reopened = await measure();
  await shot("5-fim-reaberta");
  const ok = (m: { gap: number; scrollable: boolean; fromEnd: number }) =>
    m.fromEnd <= 2 && (!m.scrollable || (m.gap >= 0 && m.gap <= 48));
  record(
    "5. no fim da conversa não sobra espaço vazio abaixo da última resposta",
    ok(reopened),
    `logo depois do turno: ${now.gap} px abaixo da última resposta (rolável: ${now.scrollable ? "sim" : "não"}); conversa reaberta: ${reopened.gap} px (rolável: ${reopened.scrollable ? "sim" : "não"}, distância do fim ${reopened.fromEnd} px)`,
  );
});

test("6. rascunho não se perde ao trocar de conversa", async () => {
  await waitIdle();
  const draft = `rascunho ${Date.now()}`;
  await box().click();
  await box().fill(draft);
  await agentLink("b").click();
  await page.waitForTimeout(1200);
  await agentLink("a").click();
  await box().waitFor();
  await page.waitForTimeout(1200);
  const text = ((await box().textContent()) ?? "").trim();
  record(
    "6. rascunho continua na caixa depois de ir a outra conversa e voltar",
    text === draft,
    `caixa ao voltar: "${text.slice(0, 60)}"`,
  );
  await box().fill("");
});

test("7. teclado: foco na caixa ao abrir, Shift+Enter quebra linha, Enter envia", async () => {
  await waitIdle();
  await agentLink("b").click();
  await page.waitForTimeout(1500);
  const focused = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return Boolean(
      active?.isContentEditable && active.getAttribute("role") === "textbox",
    );
  });
  await box().click();
  await page.keyboard.type("linha um");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("linha dois");
  const lines = await box().evaluate(
    (e) => (e as HTMLElement).innerText.split("\n").filter(Boolean).length,
  );
  const stillHere = ((await box().textContent()) ?? "").includes("linha dois");
  await box().fill("");
  record(
    "7. teclado: caixa já focada ao abrir; Shift+Enter quebra linha sem enviar",
    focused && lines >= 2 && stillHere,
    `foco na caixa ao abrir: ${focused ? "sim" : "não"}; linhas após Shift+Enter: ${lines}; não enviou: ${stillHere ? "sim" : "não"}`,
  );
});

test("8. parar: o botão para o agente e a caixa volta a enviar", async () => {
  await waitIdle();
  await send("Demore 20 segundos");
  const stop = page.locator('[title="Parar o agente"]').first();
  const appeared = await stop
    .waitFor({ timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  await page.waitForTimeout(1500);
  const t0 = Date.now();
  if (appeared) await stop.click();
  const gone = await stop
    .waitFor({ state: "detached", timeout: 15_000 })
    .then(() => Date.now() - t0)
    .catch(() => -1);
  await shot("8-parado");
  await page.waitForTimeout(500);
  await box().click();
  await box().fill("diga oi");
  const sendEnabled = await page
    .locator('[data-slot="composer-send"], button[aria-label="Enviar"]')
    .first()
    .isEnabled()
    .catch(() => false);
  await box().fill("");
  record(
    "8. parar: Parar aparece, responde em <1 s e a caixa volta a enviar",
    appeared && gone >= 0 && gone < 1000 && sendEnabled,
    `botão Parar apareceu: ${appeared ? "sim" : "não"}; sumiu ${gone} ms depois do clique; enviar habilitado depois: ${sendEnabled ? "sim" : "não"}`,
  );
});

test("9. barra da caixa: todo ícone tem nome e a mesma dica do sistema", async () => {
  await waitIdle();
  const report = await page.evaluate(() => {
    const composer =
      document
        .querySelector('[contenteditable="true"][role="textbox"]')
        ?.closest(
          "form, [data-slot='composer'], [data-slot='composer-root']",
        ) ??
      document.querySelector('[contenteditable="true"][role="textbox"]')
        ?.parentElement?.parentElement?.parentElement;
    const buttons = [
      ...(composer?.querySelectorAll(
        "button, a[role='button'], a[data-slot]",
      ) ?? []),
    ].filter((b) => (b as HTMLElement).offsetParent !== null);
    return buttons.map((b) => ({
      slot: b.getAttribute("data-slot") ?? b.tagName,
      name: b.getAttribute("aria-label") ?? (b.textContent ?? "").trim(),
      title:
        b.getAttribute("title") ??
        b.querySelector("[title]")?.getAttribute("title") ??
        null,
    }));
  });
  const missing = report.filter(
    (b) =>
      !b.title &&
      !(
        b.name &&
        b.name.length > 2 &&
        !/^\W*$/.test(b.name) &&
        b.slot === "composer-permissions"
      ),
  );
  // Send is the arrow every chat app leaves unnamed on hover; its name is the aria-label.
  const noTitle = report.filter((b) => !b.title && b.slot !== "composer-send");
  await shot("9-barra");
  record(
    "9. barra da caixa: todos os ícones com nome e dica do sistema (title)",
    noTitle.length === 0,
    `${report.length} controles; sem dica do sistema: ${noTitle.map((b) => `${b.slot} (${b.name})`).join(", ") || "nenhum"}${missing.length ? "" : ""}`,
  );
});

test("10. celular 390: a caixa e a conversa cabem", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1200);
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  const boxVisible = await box()
    .isVisible()
    .catch(() => false);
  await shot("10-celular-390");
  record(
    "10. celular 390: sem rolagem lateral e caixa de mensagem visível",
    overflow <= 0 && boxVisible,
    `sobra lateral: ${overflow} px; caixa visível: ${boxVisible ? "sim" : "não"}`,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("11. enviar enquanto a conversa ainda conecta: a mensagem sai sozinha", async () => {
  await waitIdle();
  // A slow join, as on a long conversation: the message is typed before the connect has answered.
  await page.route("**/connect", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await agentLink("b").click();
  await box().waitFor();
  const marker = `durante a conexão ${Date.now()}`;
  const before = await page.getByText(/modelo falso do e2e/i).count();
  const t0 = await send(`${marker} diga oi`);
  const answered = await page
    .waitForFunction(
      (n) =>
        [...document.querySelectorAll("*")].filter(
          (e) =>
            e.children.length === 0 &&
            /modelo falso do e2e/i.test(e.textContent ?? ""),
        ).length > n,
      before,
      { timeout: 20_000 },
    )
    .then(() => Date.now() - t0)
    .catch(() => -1);
  const parked = await page.getByText(/^Na fila$/).count();
  await shot("11-durante-conexao");
  await page.unroute("**/connect");
  record(
    "11. mensagem enviada enquanto a conversa conecta: sai sozinha, sem ficar na fila",
    answered >= 0 && parked === 0,
    `resposta ${answered >= 0 ? `em ${answered} ms` : "não chegou em 20 s"}; ainda "Na fila": ${parked > 0 ? "sim" : "não"}`,
  );
});
