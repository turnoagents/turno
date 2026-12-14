/**
 * #282 — Settings › Notifications › Alerts on this device, in the five states the screen can show.
 *
 * The browser's real permission, service worker and push service are not part of a screenshot; the
 * dev-only `?push=` switch in `web-push.tsx` draws each state without asking anybody. The states are
 * the four the brief names plus the iPhone-outside-the-Home-Screen sentence.
 *
 * Run:
 *   scripts/verify-e2e.sh push-282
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
  "../../../../turno/entregas/2026-11-17/282-prisma/capturas",
);
mkdirSync(SHOTS, { recursive: true });

const STATES = ["off", "on", "denied", "unsupported", "install"] as const;
type State = (typeof STATES)[number];
type Locale = "pt-BR" | "en";

const COPY: Record<
  Locale,
  {
    title: string;
    routingTitle: string;
    sentences: Record<State, RegExp>;
  }
> = {
  "pt-BR": {
    title: "Avisos neste aparelho",
    routingTitle: "Para onde vão as atualizações",
    sentences: {
      off: /Receba um aviso quando um agente responde ou precisa de você/,
      on: /Este navegador recebe um aviso quando um agente responde/,
      denied: /Os avisos estão bloqueados para este site/,
      unsupported: /Este navegador não recebe avisos/,
      install: /No iPhone, adicione o Turno à tela de início/,
    },
  },
  en: {
    title: "Alerts on this device",
    routingTitle: "Where updates go",
    sentences: {
      off: /Get an alert when a Bot replies or needs you/,
      on: /This browser gets an alert when a Bot replies or needs you/,
      denied: /Alerts are blocked for this site/,
      unsupported: /This browser can't receive alerts/,
      install: /On iPhone, add Turno to the Home Screen/,
    },
  },
};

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
  state: State,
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
  await page.goto(`${BASE}/settings/notifications?push=${state}`, {
    waitUntil: "domcontentloaded",
  });
  // The page's own answers decide whether those sections show an empty state or stay out; the
  // routing heading only appears after its query settles, so the picture is never of a skeleton.
  await page
    .getByRole("heading", { name: COPY[locale].routingTitle, exact: true })
    .waitFor({ state: "visible", timeout: 60_000 });
  return { context, page };
}

test("the control in every state, two languages, two sizes, light and dark", async () => {
  for (const locale of ["pt-BR", "en"] as const) {
    for (const state of STATES) {
      for (const theme of ["light", "dark"] as const) {
        for (const [size, viewport] of [
          ["1440", e2eConfig.desktop],
          ["390", e2eConfig.mobile],
        ] as const) {
          const { context, page } = await screen(
            locale,
            theme,
            viewport,
            state,
          );
          try {
            const section = page
              .locator("section")
              .filter({
                has: page.getByRole("heading", {
                  name: COPY[locale].title,
                  exact: true,
                }),
              })
              .first();
            await section.waitFor({ state: "visible", timeout: 60_000 });
            await section.scrollIntoViewIfNeeded();
            await page
              .getByText(COPY[locale].sentences[state])
              .first()
              .waitFor({ state: "visible", timeout: 30_000 });
            await page.waitForTimeout(200);
            await page.screenshot({
              path: join(
                SHOTS,
                `${state}-${locale === "en" ? "en" : "pt"}-${size}-${theme}.png`,
              ),
            });
          } finally {
            await context.close();
          }
        }
      }
    }
  }
}, 600000);
