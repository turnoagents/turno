import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";
import {
  seedFakePlanForEmail,
  waitForFakePlanListed,
} from "../support/fake-plan";

/*
 * #802: the context pill on the message bar. Opens the window, steps the conversation down to a
 * smaller size, checks the server kept it across a reload, then puts the model's default back.
 */
const OUT = process.env.CONTEXT_OUT ?? "/tmp/contexto-802";
const BASE = e2eConfig.baseURL;

/** A Bot on the fake plan's model and one conversation with it, made through the API. */
async function openConversation(page: Page): Promise<string> {
  const { accountId } = seedFakePlanForEmail(e2eConfig.adminEmail);
  await waitForFakePlanListed(page, BASE, accountId);
  const created = await page.request.post(`${BASE}/api/agents`, {
    data: {
      name: "Clara",
      title: "Contexto",
      roleDescription: "Responde curto.",
      visibility: "private",
    },
  });
  if (![200, 201].includes(created.status()))
    throw new Error(`agent: ${created.status()}`);
  const botId = ((await created.json()) as { agent: { id: string } }).agent.id;
  const saved = await page.request.patch(`${BASE}/api/agents/${botId}`, {
    data: { model: { provider: "openai", model: "gpt-6-luna", accountId } },
  });
  if (!saved.ok()) throw new Error(`model: ${saved.status()}`);
  const channel = await page.request.post(`${BASE}/api/channels`, {
    data: { agentIds: [botId] },
  });
  if (!channel.ok()) throw new Error(`channel: ${channel.status()}`);
  const id = ((await channel.json()) as { channel: { id: string } }).channel.id;
  return `${BASE}/channel/${id}`;
}

test("#802: pílula de contexto, janela e limite por conversa", async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const log: string[] = [];
  const errors: string[] = [];
  let conversation = "";
  try {
    for (const locale of ["pt-BR", "en"] as const) {
      for (const scheme of ["light", "dark"] as const) {
        const ctx = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          colorScheme: scheme,
        });
        await ctx.addInitScript(
          ({ value, lang }) => {
            window.localStorage.setItem("openbot-theme", value);
            window.localStorage.setItem("openbot.locale", lang);
          },
          { value: scheme, lang: locale },
        );
        const page = await ctx.newPage();
        page.on("pageerror", (e) => errors.push(String(e)));
        page.on("response", async (r) => {
          if (r.url().includes("/context-"))
            log.push(
              `rede ${r.request().method()} ${r.status()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{20,}/, ":id")}${new URL(r.url()).search} ${r.status() >= 400 ? (await r.text().catch(() => "")).slice(0, 160) : ""}`,
            );
        });
        await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
        if (!conversation) conversation = await openConversation(page);
        for (const [w, h] of [
          [1440, 900],
          [390, 844],
        ] as const) {
          await page.setViewportSize({ width: w, height: h });
          await page.goto(conversation, { waitUntil: "domcontentloaded" });
          const pill = page.locator('[data-slot="composer-context"]').first();
          await pill.waitFor({ timeout: 30_000 });
          await page.waitForTimeout(600);
          const tag = `${w}-${scheme}-${locale}`;
          await page.screenshot({ path: `${OUT}/pilula-${tag}.png` });
          await pill.click();
          const popup = page
            .locator('[data-slot="composer-context-window"]')
            .first();
          await popup.waitFor({ timeout: 10_000 });
          await page.waitForTimeout(300);
          const box = await popup.boundingBox();
          const overflow = await popup.evaluate((el) =>
            Array.from(el.querySelectorAll("*"))
              .filter((n) => n.scrollWidth > n.clientWidth + 1)
              .map((n) => (n.textContent ?? "").slice(0, 30)),
          );
          log.push(
            `${tag}: pílula "${await pill.innerText()}"; janela ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} em x=${Math.round(box?.x ?? 0)}; texto estourando: ${overflow.length ? overflow.join(" | ") : "nenhum"}`,
          );
          await page.screenshot({ path: `${OUT}/janela-${tag}.png` });

          if (w === 1440 && scheme === "light" && locale === "pt-BR") {
            const sizes = popup.locator("fieldset button");
            const count = await sizes.count();
            log.push(
              `tamanhos: ${count ? (await sizes.allInnerTexts()).join(" / ") : "nenhum (um tamanho só)"}`,
            );
            if (count > 1) {
              const header = popup.locator("span.tabular-nums").first();
              const before = await header.innerText();
              await sizes.first().click();
              await page.waitForTimeout(1200);
              const after = await header.innerText();
              log.push(`limitar: "${before}" → "${after}"`);
              await page.screenshot({ path: `${OUT}/limitada-${tag}.png` });
              await page.reload({ waitUntil: "domcontentloaded" });
              await page
                .locator('[data-slot="composer-context"]')
                .first()
                .click();
              await page.waitForTimeout(800);
              const kept = await page
                .locator(
                  '[data-slot="composer-context-window"] span.tabular-nums',
                )
                .first()
                .innerText();
              log.push(`depois de recarregar (vem do servidor): "${kept}"`);
              expect(kept).toBe(after);
              await page
                .locator(
                  '[data-slot="composer-context-window"] fieldset button',
                )
                .last()
                .click();
              await page.waitForTimeout(1200);
              const back = await page
                .locator(
                  '[data-slot="composer-context-window"] span.tabular-nums',
                )
                .first()
                .innerText();
              log.push(`voltar ao padrão: "${back}"`);
              expect(back).toBe(before);
            }
          }
          await page.keyboard.press("Escape");
        }
        await ctx.close();
      }
    }
  } finally {
    log.push(
      `erros de página: ${errors.length} ${errors.slice(0, 2).join(" // ")}`,
    );
    writeFileSync(`${OUT}/log.txt`, log.join("\n"));
    await browser.close();
  }
  expect(errors).toHaveLength(0);
}, 400_000);
