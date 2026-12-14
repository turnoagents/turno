/**
 * The language a computer's Chromium opens in.
 *
 * WHY. A Chromium started with nothing said opens in English: its tabs read "New tab", its address
 * bar "Search or type an address", and every page is sent `Accept-Language: en-US`. A person in
 * Turno works in pt-BR, so the browser a Bot drives looked like somebody else's. The language is a
 * deployment setting (`COMPUTER_LOCALE`), because the person's own choice lives in their browser and
 * never reaches the server; unset, it is Turno's own, pt-BR (#121).
 *
 * HOW. Chromium's UI language is the `--lang` switch, and the pages' language is the context's
 * `locale` (Playwright sends it as `Accept-Language` and as `navigator.language`). The value is a
 * language tag: `pt-BR`, `en`, `es-419`. A value that is not one refuses to start, naming it, the
 * way every other setting that cannot be read does — a browser that opens in a language nobody chose
 * is the failure this exists to end, and silently falling back would hide a typo in a deployment.
 */

export const COMPUTER_LOCALE_ENV = "COMPUTER_LOCALE";

/** Turno's own language, as the app's generated config defaults to (app/src/i18n/index.ts). */
export const DEFAULT_COMPUTER_LOCALE = "pt-BR";

const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/**
 * The locale a setting names, normalized: the language lowercased and a two-letter region uppercased,
 * so `pt-br` is the `pt-BR` Chromium's language packs are named after. Unset or blank is the
 * default. Anything that is not a language tag throws, naming the value.
 */
export function computerLocale(value: string | undefined): string {
  const raw = value?.trim();
  if (!raw) return DEFAULT_COMPUTER_LOCALE;
  if (!LANGUAGE_TAG.test(raw)) {
    throw new Error(
      `${COMPUTER_LOCALE_ENV}: ${JSON.stringify(value)} is not a language tag like pt-BR.`,
    );
  }
  const [language = "", ...rest] = raw.split("-");
  return [
    language.toLowerCase(),
    ...rest.map((part) =>
      part.length === 2
        ? part.toUpperCase()
        : part.length === 4
          ? part.slice(0, 1).toUpperCase() + part.slice(1).toLowerCase()
          : part.toLowerCase(),
    ),
  ].join("-");
}

/**
 * The `Accept-Language` value a page is sent for a locale: the locale itself, then its language, so a
 * site without `pt-BR` still gets Portuguese rather than English. Quality order follows.
 */
export function acceptLanguageFor(locale: string): string {
  const base = (locale.split("-")[0] ?? locale).toLowerCase();
  return base === locale.toLowerCase() ? locale : `${locale},${base};q=0.9`;
}

/**
 * The Chromium switch that puts its own interface (the "New tab" label, the address bar's
 * placeholder) in the language: `--lang`. The pages' language is the Playwright context's `locale`
 * ({@link localeContextOptions}), because a switch alone does not change `navigator.language`.
 */
export function localeLaunchArgs(locale: string): string[] {
  return [`--lang=${locale}`];
}

/**
 * The Playwright context options that make every page a browser opens speak the language: Playwright
 * sends `Accept-Language` and sets `navigator.language` from `locale`. `extraHTTPHeaders` names the
 * header explicitly so a server reading requests sees the same value the switch implies, and so a
 * test can hold it without a browser.
 */
export function localeContextOptions(locale: string): {
  locale: string;
  extraHTTPHeaders: Record<string, string>;
} {
  return {
    locale,
    extraHTTPHeaders: { "Accept-Language": acceptLanguageFor(locale) },
  };
}
