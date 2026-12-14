import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { appConfig } from "../lib/generated/application-config";

export const LOCALES = ["en", "pt-BR"] as const;
export type Locale = (typeof LOCALES)[number];

const STORAGE_KEY = "openbot.locale";

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "pt-BR";
}

/**
 * The language the interface opens in: the person's saved choice, else the package's default,
 * else English. The package default comes from `brand.yaml` (`locale` or `default_locale`) through
 * the generated app config; English is the fallback, so a deployment that says nothing stays as
 * it is today.
 */
export function initialLocale(): Locale {
  const stored =
    typeof window === "undefined"
      ? null
      : window.localStorage.getItem(STORAGE_KEY);
  if (isLocale(stored)) return stored;
  /*
   * A BUNDLE THAT NAMES NO LOCALE SPEAKS PORTUGUESE (#121). Turno's own language is Brazilian
   * Portuguese; an older generated config, or one from a package that says nothing, used to fall
   * back to English, so the app opened in a language nobody had chosen. The person's own choice is
   * read above this line and always wins.
   */
  return isLocale(appConfig.brand.defaultLocale)
    ? appConfig.brand.defaultLocale
    : "pt-BR";
}

function announce(locale: string): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

const initial = initialLocale();

/**
 * The product's own name wherever a sentence says it. Sources and the Portuguese catalog can carry
 * either the upstream name or Turno; the deployment's `productName` (from `brand.yaml`) is what a
 * person reads, so no screen names a product that is not the one they bought.
 */
export function brandText(text: string, productName: string): string {
  return text.replace(/OpenBot|Turno/g, () => productName);
}

const brandProcessor = {
  type: "postProcessor" as const,
  name: "brand",
  process: (value: string) => brandText(value, appConfig.brand.productName),
};

let ptBrLoadPromise: Promise<void> | null = null;

/**
 * Load the translation catalog for `locale` on demand so the ~700 kB `pt-BR.json` payload stays in
 * its own cacheable chunk instead of inflating the initial `index.js` entry bundle (and English
 * sessions never download it at all). `main.tsx` awaits this before mounting React so the first
 * frame already paints in the chosen language with zero flash of untranslated text.
 */
export function ensureLocaleLoaded(locale: Locale): Promise<void> {
  if (locale !== "pt-BR") {
    return Promise.resolve();
  }
  if (i18n.hasResourceBundle("pt-BR", "translation")) {
    return Promise.resolve();
  }
  if (!ptBrLoadPromise) {
    ptBrLoadPromise = import("./locales/pt-BR.json")
      .then((mod) => {
        const catalog =
          (mod as { default?: Record<string, string> }).default ??
          (mod as unknown as Record<string, string>);
        i18n.addResourceBundle("pt-BR", "translation", catalog, true, true);
        /*
         * i18next settles `resolvedLanguage` when the language is set, and pt-BR had no catalog
         * yet then, so it stayed "en": every date formatted with it read in English inside a
         * Portuguese screen ("próxima Mon, Dec 14"). Setting it again now that the catalog exists
         * settles it on pt-BR.
         */
        if (i18n.language === "pt-BR" && i18n.resolvedLanguage !== "pt-BR") {
          return i18n.changeLanguage("pt-BR").then(() => undefined);
        }
      })
      .catch((error) => {
        ptBrLoadPromise = null;
        throw error;
      });
  }
  return ptBrLoadPromise;
}

void i18n
  .use(brandProcessor)
  .use(initReactI18next)
  .init({
    postProcess: ["brand"],
    lng: initial,
    fallbackLng: "en",
    supportedLngs: LOCALES,
    resources: {
      en: { translation: {} },
    },
    // The Portuguese catalog keys are whole English sentences, not nested paths.
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
    // v27: an empty translation is missing, and the key (English) is shown instead.
    returnEmptyString: false,
    initAsync: false,
  });

announce(initial);
i18n.on("languageChanged", announce);

let localeRequestSeq = 0;

/**
 * Load the initial locale with a deadline (default 4 s). If the locale chunk takes longer than
 * `timeoutMs`, switch to English so the app mounts without blocking, and switch to `locale` once
 * the chunk arrives (unless a newer `setLocale` call has superseded it).
 */
export async function loadInitialLocaleWithTimeout(
  locale: Locale = initialLocale(),
  timeoutMs = 4_000,
  loader: (target: Locale) => Promise<void> = ensureLocaleLoaded,
): Promise<void> {
  if (locale !== "pt-BR" || i18n.hasResourceBundle("pt-BR", "translation")) {
    return;
  }
  const seq = ++localeRequestSeq;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loadPromise = loader(locale);
  const timeoutPromise = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve("timeout");
    }, timeoutMs);
  });

  const outcome = await Promise.race([
    loadPromise.then(
      () => "loaded" as const,
      () => "failed" as const,
    ),
    timeoutPromise,
  ]);

  if (timer !== undefined) clearTimeout(timer);

  if (outcome === "timeout") {
    if (seq === localeRequestSeq) {
      await i18n.changeLanguage("en");
    }
    void loadPromise
      .then(() => {
        if (timedOut && seq === localeRequestSeq) {
          return i18n.changeLanguage(locale);
        }
        return undefined;
      })
      .catch(() => undefined);
  }
}

/** Save the choice for this browser and switch the interface once the catalog is loaded. */
export function setLocale(
  locale: Locale,
  loader: (target: Locale) => Promise<void> = ensureLocaleLoaded,
): Promise<void> {
  const seq = ++localeRequestSeq;
  if (typeof window !== "undefined") {
    window.localStorage.setItem(STORAGE_KEY, locale);
  }
  return loader(locale)
    .catch(() => undefined)
    .then(() => {
      if (seq !== localeRequestSeq) return;
      return i18n.changeLanguage(locale).then(() => undefined);
    });
}

export default i18n;
