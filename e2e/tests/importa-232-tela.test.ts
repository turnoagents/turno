/**
 * #232 — Configurações › Importar, with the contract the Atlas fixed after the pre-review.
 *
 * WHY THIS FILE EXISTS. The screen has the states a unit test does not see in place — the source
 * grid, the bundle code, the summary, the confirmation and the finished import — in two languages.
 * It also needs the route itself: on the base there is no `/settings/import`, so this file fails
 * there and passes with the change. The preview is the mock agreed with Nexus (`?mock=1`) in the
 * summary shape: `{ counts, secretsRemoved, window, excludedConversations, excludedTotal }`.
 *
 * Run:
 *   scripts/verify-e2e.sh importa-232-tela
 */
import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "../support/auth";

const BASE = e2eConfig.baseURL;
const SHOTS = resolve(
  import.meta.dir,
  "../../../../turno/entregas/2026-11-17/232ui-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

const COPY = {
  en: {
    sourceTitle: "Bring your agents",
    codeLabel: "Bundle code",
    simulate: "Simulate",
    previewTitle: "What will arrive",
    warningsTitle: "Review after importing",
    import: "Import",
    confirmTitle: "Import from OpenBot?",
    done: /Import finished: 231 items created, none updated\./,
    empty: "Nothing to import",
    error: "Couldn't read the source. Try again.",
    loading: "Reading the source…",
  },
  "pt-BR": {
    sourceTitle: "Traga seus agentes",
    codeLabel: "Código do pacote",
    simulate: "Simular",
    previewTitle: "O que vai chegar",
    warningsTitle: "Revise depois de importar",
    import: "Importar",
    confirmTitle: "Importar do OpenBot?",
    done: /Importação concluída: 231 itens criados, nenhum atualizado\./,
    empty: "Nada para importar",
    error: "Não foi possível ler a origem. Tente de novo.",
    loading: "Lendo a origem…",
  },
} as const;

type Locale = keyof typeof COPY;

let browser: Browser;
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  adminState = await context.storageState();
  await context.close();
}, 120000);
afterAll(async () => {
  await browser?.close();
});

async function screen(
  locale: Locale,
  theme: "light" | "dark",
  viewport: { width: number; height: number },
  mock: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    colorScheme: theme,
    storageState: adminState,
  });
  await context.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem("openbot.locale", locale);
      localStorage.setItem("openbot.theme", theme);
    },
    { locale, theme },
  );
  const page = await context.newPage();
  await page.goto(`${BASE}/settings/import?mock=${mock}`, {
    waitUntil: "domcontentloaded",
  });
  return { context, page };
}

async function openSource(page: Page, locale: Locale): Promise<void> {
  await page
    .getByText(COPY[locale].sourceTitle, { exact: true })
    .waitFor({ state: "visible", timeout: 30_000 });
  await page.getByRole("button", { name: /^OpenBot/ }).click();
  await page.getByRole("dialog").last().waitFor({
    state: "visible",
    timeout: 30_000,
  });
}

async function simulate(page: Page, locale: Locale): Promise<void> {
  await page.getByLabel(COPY[locale].codeLabel).fill("demo-232");
  await page.getByRole("button", { name: COPY[locale].simulate }).click();
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test("the source, the bundle code, the summary, the confirmation and the end, both languages", async () => {
  for (const locale of ["en", "pt-BR"] as const) {
    for (const theme of ["light", "dark"] as const) {
      for (const [label, viewport] of [
        ["1440", e2eConfig.desktop],
        ["390", e2eConfig.mobile],
      ] as const) {
        const name = `${locale === "en" ? "en" : "pt"}-${label}-${theme}`;
        const { context, page } = await screen(
          locale,
          theme,
          viewport,
          "ready",
        );
        try {
          await page
            .getByText(COPY[locale].sourceTitle, { exact: true })
            .waitFor({ state: "visible", timeout: 30_000 });
          // The Hermes logo is a PNG: wait for it to decode before the screenshot.
          await page.waitForFunction(() =>
            Array.from(document.images).every(
              (image) => image.complete && image.naturalWidth > 0,
            ),
          );
          await page.waitForTimeout(150);
          await shot(page, `fonte-${name}`);
          await openSource(page, locale);
          await page.getByLabel(COPY[locale].codeLabel).fill("demo-232");
          await shot(page, `pacote-${name}`);
          await page
            .getByRole("button", { name: COPY[locale].simulate })
            .click();
          await page
            .getByText(COPY[locale].previewTitle, { exact: true })
            .waitFor({ state: "visible", timeout: 30_000 });
          await page
            .getByText(COPY[locale].warningsTitle, { exact: true })
            .scrollIntoViewIfNeeded();
          await shot(page, `previa-${name}`);

          // The left-out list is open by default; this proves its rows and keeps the hint visible.
          await page
            .getByText("Planejamento antigo", { exact: true })
            .first()
            .scrollIntoViewIfNeeded();
          await page
            .getByRole("button", { name: /^Left out|^Ficaram de fora/ })
            .waitFor({ state: "visible", timeout: 20_000 });
          await shot(page, `previa-dicas-${name}`);

          await page
            .getByRole("dialog")
            .last()
            .getByRole("button", { name: COPY[locale].import, exact: true })
            .click();
          await page
            .getByText(COPY[locale].confirmTitle, { exact: true })
            .waitFor({ state: "visible", timeout: 20_000 });
          // The dialog fades in; the screenshot is of the settled state, not its first frame.
          await page.waitForTimeout(350);
          await shot(page, `confirmar-${name}`);
          await page
            .getByRole("dialog")
            .last()
            .getByRole("button", { name: COPY[locale].import, exact: true })
            .click();
          await page
            .getByText(COPY[locale].done)
            .first()
            .waitFor({ state: "visible", timeout: 30_000 });
          await page
            .getByText(COPY[locale].warningsTitle, { exact: true })
            .first()
            .scrollIntoViewIfNeeded();
          await shot(page, `concluido-${name}`);
        } finally {
          await context.close();
        }
      }
    }
  }
}, 600000);

test("loading, empty and failed states, in both languages", async () => {
  for (const locale of ["en", "pt-BR"] as const) {
    const state = locale === "en" ? "en" : "pt";
    {
      const { context, page } = await screen(
        locale,
        "light",
        e2eConfig.desktop,
        "slow",
      );
      try {
        await openSource(page, locale);
        await simulate(page, locale);
        await page
          .getByText(COPY[locale].loading, { exact: true })
          .waitFor({ state: "visible", timeout: 20_000 });
        await shot(page, `carregando-${state}-1440-light`);
      } finally {
        await context.close();
      }
    }
    for (const [kind, mock, copy] of [
      ["vazio", "empty", COPY[locale].empty],
      ["erro", "error", COPY[locale].error],
    ] as const) {
      for (const [label, viewport] of [
        ["1440", e2eConfig.desktop],
        ["390", e2eConfig.mobile],
      ] as const) {
        const { context, page } = await screen(locale, "light", viewport, mock);
        try {
          await openSource(page, locale);
          await simulate(page, locale);
          await page
            .getByText(copy, { exact: true })
            .first()
            .waitFor({ state: "visible", timeout: 20_000 });
          await shot(page, `${kind}-${state}-${label}-light`);
        } finally {
          await context.close();
        }
      }
    }
  }
}, 300000);
