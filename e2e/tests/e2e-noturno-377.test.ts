/**
 * #377 — the E2E night defects Vértice fixed, on the mounted app.
 *
 * D04 (a 404 for /api/channels/new on a new conversation), D05 (a 404 for the Hermes memories of a
 * deployment without Hermes), D06 (a page error that the test harness itself caused, see below),
 * D07 (a disabled Sign in button swallowing the click), D08 ("You" on a memory made on screen) and
 * D18 (a link that only says it is dead after the password).
 *
 * D01, D02, D03 and D09 belong to other owners and are skipped here. D06's assertion changed: the
 * old one listened for page errors while its own `addInitScript` wrote to `localStorage`, and a
 * sandboxed iframe has no such storage, so the error was the harness's, not the page's.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { acceptInvite, createInvite, signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? e2eConfig.adminEmail;
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? e2eConfig.adminPassword;
const INVITEE_PASSWORD = e2eConfig.inviteePassword;

/** PNG 2×2 válido (o servidor sniffa o tipo e recusa outro conteúdo). */
const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGM4kWIERAwQCgAorgV5QuEn7gAAAABJRU5ErkJggg==",
  "base64",
);

function browserPath(): string | undefined {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  try {
    const dir = readdirSync(cache)
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort()
      .at(-1);
    return dir
      ? join(
          cache,
          dir,
          "chrome-headless-shell-mac-arm64",
          "chrome-headless-shell",
        )
      : undefined;
  } catch {
    return undefined;
  }
}

let browser: Browser;
let admin: BrowserContext;
let page: Page;

async function newContext(width = 1440, height = 900): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height },
  });
  await context.addInitScript(() => {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot.theme", "light");
  });
  return context;
}

async function post(
  path: string,
  data: unknown,
): Promise<{ agent: { id: string }; channel: { id: string } }> {
  const response = await page.request.post(`${BASE}${path}`, { data });
  if (!response.ok())
    throw new Error(`${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}

async function createAgent(name: string): Promise<string> {
  const created = await post("/api/agents", {
    name,
    title: "QA #371",
    roleDescription: "Agente do E2E noturno.",
    visibility: "public",
  });
  return created.agent.id as string;
}

async function createChannel(agentId: string): Promise<string> {
  const created = await post("/api/channels", { agentIds: [agentId] });
  return created.channel.id as string;
}

/** 4xx/5xx das chamadas do app (o WebSocket de eventos fica de fora: é do proxy do Vite). */
function watchHttpErrors(target: Page): string[] {
  const errors: string[] = [];
  target.on("response", (response) => {
    const url = response.url();
    if (
      response.status() >= 400 &&
      !/channels\/events|get-session|favicon/.test(url)
    )
      errors.push(
        `${response.status()} ${response.request().method()} ${url.replace(BASE, "")}`,
      );
  });
  return errors;
}

beforeAll(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: browserPath(),
  });
  admin = await newContext();
  page = await admin.newPage();
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

describe("DEFEITO — acabamento e textos", () => {
  test.skip("D01 (P2): o nome longo de um agente não passa por cima da hora na barra lateral", async () => {
    const name =
      "Pedro Henrique de Albuquerque Cavalcanti Montenegro Sobrinho Neto da Silva";
    const agentId = await createAgent(name);
    const channelId = await createChannel(agentId);
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForTimeout(2500);
    const geometry = await page.evaluate((agentName) => {
      const row = Array.from(document.querySelectorAll("a")).find((a) =>
        (a.textContent ?? "").includes(agentName.slice(0, 20)),
      );
      if (!row) return null;
      const leaves = Array.from(row.querySelectorAll("span")).filter(
        (span) =>
          span.children.length === 0 && (span.textContent ?? "").trim() !== "",
      );
      const nameEl = leaves.find((span) =>
        (span.textContent ?? "").startsWith(agentName.slice(0, 12)),
      );
      const timeEl = leaves.at(-1);
      if (!nameEl || !timeEl) return null;
      const nameBox = nameEl.getBoundingClientRect();
      const slot = (
        nameEl.parentElement as HTMLElement
      ).getBoundingClientRect();
      return {
        nameRight: nameBox.right,
        slotRight: slot.right,
        timeLeft: timeEl.getBoundingClientRect().left,
        rowRight: row.getBoundingClientRect().right,
      };
    }, name);
    expect(geometry).not.toBeNull();
    // O nome fica dentro do espaço que a linha lhe dá (corta com reticências), não passa por cima da hora
    // nem da borda da barra lateral.
    expect(geometry!.nameRight).toBeLessThanOrEqual(geometry!.slotRight + 1);
    expect(geometry!.nameRight).toBeLessThanOrEqual(geometry!.timeLeft + 1);
    expect(geometry!.nameRight).toBeLessThanOrEqual(geometry!.rowRight + 1);
  }, 60_000);

  test.skip("D02 (P2): o estado vazio das menções está em português", async () => {
    const agentId = await createAgent("QA Mencao 371");
    const channelId = await createChannel(agentId);
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForTimeout(2000);
    const box = page
      .locator('[contenteditable="true"][role="textbox"]')
      .first();
    await box.click();
    await box.fill("@zzzzqq");
    await page.waitForTimeout(1200);
    const body = await page.locator("body").innerText();
    expect(body).not.toContain("No agents in this conversation");
    await box.fill("");
  }, 60_000);

  test.skip("D03 (P2): a foto do agente aparece na lista de Rotinas, igual à barra lateral", async () => {
    const agentId = await createAgent("QA Foto 371");
    const channelId = await createChannel(agentId);
    const uploaded = await page.request.post(
      `${BASE}/api/agents/${agentId}/avatar`,
      {
        headers: { "content-type": "image/png" },
        data: PNG_2X2,
      },
    );
    expect(uploaded.status()).toBe(200);
    await post("/api/routines", {
      agentId,
      channelId,
      title: "Rotina da foto 371",
      instruction: "Diga oi.",
      cron: "0 9 * * 1-5",
      timezone: "America/Sao_Paulo",
    });
    await page.goto(`${BASE}/routines`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    const card = page.locator("div", { hasText: "Rotina da foto 371" }).last();
    const photos = await card
      .locator(`img[src*="/api/agents/${agentId}/avatar"]`)
      .count();
    expect(photos).toBeGreaterThan(0);
  }, 60_000);

  test('D08 (P2): a origem de uma memória criada na tela aparece em português ("Você"), não "You"', async () => {
    await page.goto(`${BASE}/knowledge/memory`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForTimeout(2000);
    await page.getByRole("button", { name: /Lembrar um fato/ }).click();
    const field = page
      .locator("[role=dialog] textarea, [role=dialog] input")
      .first();
    await field.fill("Memória do E2E noturno 371 criada pela tela.");
    await page
      .getByRole("button", { name: /Salvar|Lembrar|Adicionar/ })
      .last()
      .click();
    await page.waitForTimeout(1800);
    const row = page
      .getByText("Memória do E2E noturno 371 criada pela tela.", {
        exact: true,
      })
      .first()
      .locator('xpath=ancestor::div[.//button[normalize-space()="Editar"]][1]');
    const text = await row.innerText();
    expect(text).not.toMatch(/\bYou\b/);
  }, 60_000);

  test.skip('D09 (P2): o cartão "Aprendizado automático" da Administração abre a página dele (não volta para /admin)', async () => {
    await page.goto(`${BASE}/admin`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    const link = page.locator('a[href="/admin/learning"]').first();
    expect(await link.count()).toBeGreaterThan(0);
    await link.click();
    await page.waitForTimeout(2000);
    expect(new URL(page.url()).pathname.replace(/\/$/, "")).toBe(
      "/admin/learning",
    );
  }, 60_000);

  test("D07 (P3): o botão Entrar não fica desativado com os campos vazios (a validação aparece ao enviar)", async () => {
    const guest = await newContext();
    const guestPage = await guest.newPage();
    await guestPage.goto(`${BASE}/sign`, { waitUntil: "domcontentloaded" });
    const enter = guestPage.getByRole("button", { name: "Entrar" });
    await enter.waitFor();
    expect(await enter.isDisabled()).toBe(false);
    await guest.close();
  }, 60_000);
});

describe("DEFEITO — console e rede", () => {
  test("D04 (P3): abrir um agente por /channel/new?agent= não chama /api/channels/new (404)", async () => {
    const agentId = await createAgent("QA Novo 371");
    const errors = watchHttpErrors(page);
    await page.goto(`${BASE}/channel/new?agent=${agentId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForTimeout(2500);
    expect(errors.filter((line) => line.includes("/api/channels/new"))).toEqual(
      [],
    );
  }, 60_000);

  test("D05 (P3): a aba Agente do painel não chama /api/learning/hermes/<agente>/memories (404)", async () => {
    const agentId = await createAgent("QA Painel 371");
    const channelId = await createChannel(agentId);
    const errors = watchHttpErrors(page);
    await page.goto(`${BASE}/channel/${channelId}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForTimeout(2500);
    const toggle = page
      .getByRole("button", { name: /Mostrar painel|Abrir painel/ })
      .first();
    if (await toggle.count()) await toggle.click();
    await page.getByRole("tab", { name: "Agente" }).click({ timeout: 8000 });
    await page.waitForTimeout(2500);
    expect(
      errors.filter((line) => line.includes("/api/learning/hermes")),
    ).toEqual([]);
  }, 60_000);

  test("D06 (P3): /admin/playground abre sem erro de página", async () => {
    /*
     * THE CONTEXT HAS NO INIT SCRIPT. The night's failure was the harness's: every context wrote
     * `openbot.locale` and `openbot.theme` into `localStorage` from an init script, and an init
     * script also runs inside the playground's `sandbox="allow-scripts"` iframe, which has no
     * storage to write to — so the SecurityError belonged to the probe, not the page. A fresh
     * context with no init script asks the question the defect meant to ask.
     */
    const context = await browser.newContext({
      baseURL: BASE,
      viewport: { width: 1440, height: 900 },
      storageState: await admin.storageState(),
    });
    const pageErrors: string[] = [];
    const fresh = await context.newPage();
    fresh.on("pageerror", (error) => pageErrors.push(String(error)));
    await fresh.goto(`${BASE}/admin/playground`, {
      waitUntil: "domcontentloaded",
    });
    await fresh.waitForTimeout(3000);
    await context.close();
    expect(pageErrors).toEqual([]);
  }, 60_000);
});

describe("DEFEITO — convite e redefinição (#377, D18)", () => {
  test("a made-up invitation link says it is dead before the form", async () => {
    const guest = await newContext();
    const guestPage = await guest.newPage();
    await guestPage.goto(
      `${BASE}/accept-invitation?token=made-up-token-for-the-e2e`,
      { waitUntil: "domcontentloaded" },
    );
    await guestPage.waitForTimeout(2500);

    const body = await guestPage.locator("body").innerText();
    expect(body).not.toContain("Accept invitation");
    // The heading, in whichever language the context is reading.
    expect(body).toMatch(/no longer valid|não vale mais/i);
    await guest.close();
  }, 60_000);

  test("a made-up reset link says it is dead instead of drawing the password form", async () => {
    const guest = await newContext();
    const guestPage = await guest.newPage();
    await guestPage.goto(`${BASE}/reset-password?token=made-up-reset-token`, {
      waitUntil: "domcontentloaded",
    });
    await guestPage.waitForTimeout(2000);

    const body = await guestPage.locator("body").innerText();
    expect(body).toMatch(/not valid|não é mais válido|no longer valid/i);
    expect(await guestPage.locator("#new-password").count()).toBe(0);
    await guest.close();
  }, 60_000);
});

describe("ACESSO — guarda (passa hoje)", () => {
  test("a pessoa convidada não é administradora e não enxerga o que é do admin", async () => {
    const email = `noturno371.${Date.now() % 1000000}@turno.local`;
    const link = await createInvite(page, email);
    const guest = await newContext();
    const guestPage = await guest.newPage();
    await acceptInvite(guestPage, link, "Pessoa 371", INVITEE_PASSWORD);
    await signIn(guestPage, email, INVITEE_PASSWORD);

    const adminAgent = await createAgent("QA Privado 371");
    const adminChannel = await createChannel(adminAgent);
    await post("/api/memory", { content: "Segredo do admin 371" });

    for (const path of [
      "/api/admin/people",
      "/api/admin/usage",
      "/api/admin/credentials",
    ]) {
      const response = await guestPage.request.get(`${BASE}${path}`);
      expect(response.status(), path).toBe(403);
    }
    expect(
      (
        await guestPage.request.get(`${BASE}/api/channels/${adminChannel}`)
      ).status(),
    ).toBe(404);
    const memories = (await (
      await guestPage.request.get(`${BASE}/api/memory`)
    ).json()) as {
      memories: Array<{ content: string }>;
    };
    expect(
      memories.memories.some((memory) =>
        memory.content.includes("Segredo do admin 371"),
      ),
    ).toBe(false);
    expect(
      (
        await guestPage.request.patch(`${BASE}/api/agents/${adminAgent}`, {
          data: {
            name: "Hackeado",
            title: "x",
            roleDescription: "y",
            visibility: "public",
          },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await guestPage.request.delete(`${BASE}/api/agents/${adminAgent}`)
      ).status(),
    ).toBe(403);
    await guest.close();
  }, 120_000);
});
