/**
 * Screen captures in every variant the review asks for (pt-BR and en, 1920 and 390 (1280 on request), light and
 * dark), several at a time instead of one after the other (agility, 12/12).
 *
 * One signed-in session is made once and shared by every variant through its storage state; each
 * variant gets its own browser context, so locale, theme and viewport never leak between them.
 *
 *   const shots = await captureVariants({ out, concurrency: 4, run: async ({ page, tag }) => {
 *     await page.goto("/servers");
 *     await page.screenshot({ path: join(out, `${tag}-tela.png`) });
 *   }});
 *
 * `only` limits the run to some variants (for a quick look at one screen after a small change).
 */
import { mkdirSync } from "node:fs";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright-core";
import { e2eConfig } from "../playwright.config";
import { signIn } from "./auth";

export type CaptureLocale = "pt-BR" | "en";
export type CaptureTheme = "light" | "dark";
export type CaptureVariant = {
  locale: CaptureLocale;
  width: 1920 | 1280 | 390;
  theme: CaptureTheme;
  /** `1920-claro-pt`, `390-escuro-en`… the prefix of every file of this variant. */
  tag: string;
};

export const ALL_VARIANTS: CaptureVariant[] = (
  ["pt-BR", "en"] as const
).flatMap((locale) =>
  ([1920, 390] as const).flatMap((width) =>
    (["light", "dark"] as const).map((theme) => ({
      locale,
      width,
      theme,
      tag: `${width}-${theme === "light" ? "claro" : "escuro"}-${locale === "en" ? "en" : "pt"}`,
    })),
  ),
);

/** Signs the admin in once, marks onboarding done and returns the session to reuse. */
export async function signedInStorage(browser: Browser) {
  const login = await browser.newContext({ baseURL: e2eConfig.baseURL });
  const page = await login.newPage();
  page.setDefaultTimeout(20_000);
  await signIn(page, e2eConfig.adminEmail, e2eConfig.adminPassword);
  await page.request.post(`${e2eConfig.baseURL}/api/me/onboarding`, {
    data: { completed: true },
  });
  const storage = await login.storageState();
  await login.close();
  return storage;
}

export async function captureVariants(options: {
  out: string;
  run: (input: {
    page: Page;
    context: BrowserContext;
    variant: CaptureVariant;
    tag: string;
  }) => Promise<void>;
  /** Variants at once. 4 keeps a laptop responsive; 8 is the whole set. */
  concurrency?: number;
  only?: (variant: CaptureVariant) => boolean;
  browser?: Browser;
}): Promise<{ notes: string[]; ms: number }> {
  const started = Date.now();
  mkdirSync(options.out, { recursive: true });
  const browser =
    options.browser ?? (await chromium.launch({ headless: true }));
  const storage = await signedInStorage(browser);
  const queue = ALL_VARIANTS.filter(options.only ?? (() => true));
  const notes: string[] = [];
  const worker = async () => {
    for (;;) {
      const variant = queue.shift();
      if (!variant) return;
      const context = await browser.newContext({
        baseURL: e2eConfig.baseURL,
        storageState: storage,
        colorScheme: variant.theme,
        viewport: {
          width: variant.width,
          height:
            variant.width === 390 ? 844 : variant.width === 1280 ? 800 : 1080,
        },
      });
      await context.addInitScript(
        ({ locale, theme }) => {
          localStorage.setItem("openbot.locale", locale);
          localStorage.setItem("openbot.theme", theme);
        },
        { locale: variant.locale, theme: variant.theme },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      try {
        await options.run({ page, context, variant, tag: variant.tag });
      } catch (error) {
        notes.push(
          `${variant.tag}: ${(error as Error).message.split("\n")[0]}`,
        );
        await page
          .screenshot({ path: `${options.out}/${variant.tag}-ERR.png` })
          .catch(() => {});
      } finally {
        await context.close();
      }
    }
  };
  const lanes = Math.max(1, Math.min(options.concurrency ?? 4, queue.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  if (!options.browser) await browser.close();
  return { notes, ms: Date.now() - started };
}
