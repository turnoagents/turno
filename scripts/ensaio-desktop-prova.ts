/**
 * A prova de telas do ensaio da beta (#483).
 *
 *   bun scripts/ensaio-desktop-prova.ts <base-url> <pasta-das-capturas>
 *
 * Abre a interface que a instalação copiada serve (a mesma que o app de desktop mostra), sem
 * storage nenhum de navegador de outra pessoa: Início, uma conversa nova e Configurações › contas
 * de IA. Recebe o login pelo `/api/me` da própria instalação — na edição pessoal não há tela de
 * entrada — e falha se ele não responder com uma pessoa.
 *
 * O Playwright é `playwright-core`, já no repositório. O Chromium é o que o time instala com
 * `bunx --bun playwright@1.62.1 install --no-shell chromium`.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const [base, out] = process.argv.slice(2);
if (!base || !out) {
  console.error("uso: bun scripts/ensaio-desktop-prova.ts <base-url> <pasta>");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const baseUrl = base.replace(/\/+$/, "");

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: "pt-BR",
  colorScheme: "dark",
  // Since #425 the installation answers only the app, which sends the install token. The rehearsal
  // proves the screens as the app sees them, so it sends the same header; without it every page is
  // "Abra o Turno pelo aplicativo".
  ...(process.env.TURNO_INSTALL_TOKEN
    ? {
        extraHTTPHeaders: {
          "x-openbot-install-token": process.env.TURNO_INSTALL_TOKEN,
        },
      }
    : {}),
});
// The app reads its language from this key; the rehearsal must judge the Portuguese screens.
await context.addInitScript(() => {
  try {
    localStorage.setItem("openbot.locale", "pt-BR");
    localStorage.setItem("openbot-theme", "dark");
  } catch {
    // A page without storage is an answer the test reads as a screen, not a crash here.
  }
});

const page = await context.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));

/** Take the screen, and say which one could not be reached. */
async function shot(name: string): Promise<void> {
  await page.screenshot({ path: `${out}/${name}.png` });
}

/**
 * A screen that is drawn is not a screen that works. The app's global error screen is
 * `data-testid="route-error"` (`app/src/components/layout/route-error.tsx`), and a page error that
 * only reached the console would leave the update "approved" with a broken interface. Both fail
 * the proof; the catch below still takes a screenshot.
 */
async function prove(step: string): Promise<void> {
  if (await page.locator('[data-testid="route-error"]').count()) {
    throw new Error(`a tela de erro do app apareceu em ${step}`);
  }
  if (pageErrors.length > 0) {
    throw new Error(`erros de página em ${step}: ${pageErrors.join(" | ")}`);
  }
}

try {
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page
    .locator('[data-slot="composer"]')
    .first()
    .waitFor({ timeout: 120_000 });

  // The login: the personal edition answers its one administrator here. A code copied from a
  // signed-out browser would answer 401 and this catches a copy that lost the account.
  const me = await page.evaluate(async () => {
    const answer = await fetch("/api/me");
    return {
      status: answer.status,
      body: answer.ok ? await answer.json() : null,
    };
  });
  const email = (me.body as { user?: { email?: string } } | null)?.user?.email;
  if (me.status !== 200 || !email) {
    throw new Error(`sem sessão em /api/me (status ${me.status})`);
  }
  await prove("Início");
  await shot("01-inicio");

  await page.goto(`${baseUrl}/channel/new`, { waitUntil: "domcontentloaded" });
  await page
    .locator('[data-slot="composer"]')
    .first()
    .waitFor({ timeout: 60_000 });
  await prove("conversa");
  await shot("02-conversa");

  await page.goto(`${baseUrl}/settings/ai`, { waitUntil: "domcontentloaded" });
  await page
    .getByText(/contas de ia/i)
    .first()
    .waitFor({ timeout: 60_000 });
  await prove("Configurações › contas de IA");
  await shot("03-configuracoes-ia");

  console.log(
    JSON.stringify({
      ok: true,
      telas: ["01-inicio", "02-conversa", "03-configuracoes-ia"],
    }),
  );
} catch (error) {
  const message = String(error);
  console.error(message);
  if (/Executable doesn't exist|browser was not found/.test(message)) {
    console.error(
      "instale o navegador: bunx --bun playwright@1.62.1 install --no-shell chromium",
    );
  }
  await shot("falha-prova").catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
