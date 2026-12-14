import { describe, expect, test } from "bun:test";
import { launchArgsFor } from "../src/browser-args";
import {
  acceptLanguageFor,
  COMPUTER_LOCALE_ENV,
  computerLocale,
  DEFAULT_COMPUTER_LOCALE,
  localeContextOptions,
  localeLaunchArgs,
} from "../src/locale";

/**
 * The language a computer's Chromium opens in (#176). A browser started with nothing said opened in
 * English ("New tab", "Search or type an address") while the person works in pt-BR.
 */
describe("the language a computer's Chromium opens in", () => {
  test("is Turno's own when the deployment says nothing", () => {
    expect(computerLocale(undefined)).toBe("pt-BR");
    expect(computerLocale("")).toBe("pt-BR");
    expect(computerLocale("   ")).toBe("pt-BR");
    expect(DEFAULT_COMPUTER_LOCALE).toBe("pt-BR");
  });

  test("is the language tag the deployment named, normalized", () => {
    expect(computerLocale("en")).toBe("en");
    expect(computerLocale("pt-br")).toBe("pt-BR");
    expect(computerLocale("PT-br")).toBe("pt-BR");
    expect(computerLocale("es-419")).toBe("es-419");
    expect(computerLocale(" zh-hant-tw ")).toBe("zh-Hant-TW");
  });

  test("refuses a value that is not a language tag, naming it", () => {
    for (const value of ["portuguese", "pt_BR", "pt BR", "../etc", "-BR"]) {
      expect(() => computerLocale(value)).toThrow(
        `${COMPUTER_LOCALE_ENV}: ${JSON.stringify(value)} is not a language tag like pt-BR.`,
      );
    }
  });

  test("sends the locale and its language as Accept-Language", () => {
    expect(acceptLanguageFor("pt-BR")).toBe("pt-BR,pt;q=0.9");
    expect(acceptLanguageFor("es-419")).toBe("es-419,es;q=0.9");
    // A bare language needs no fallback behind it.
    expect(acceptLanguageFor("en")).toBe("en");
  });

  test("puts --lang on the Chromium command line", () => {
    expect(localeLaunchArgs("pt-BR")).toEqual(["--lang=pt-BR"]);
    expect(localeLaunchArgs("en")).toEqual(["--lang=en"]);
  });

  test("the launched command carries the language, sandbox on or off", () => {
    for (const sandbox of [true, false]) {
      const args = launchArgsFor(false, sandbox, "pt-BR");
      expect(args).toContain("--lang=pt-BR");
      expect(args).toContain("--disable-dev-shm-usage");
      expect(args.filter((arg) => arg.startsWith("--lang="))).toHaveLength(1);
    }
    // A native window is the person's own browser: the flag is still what the Bot's browser runs.
    expect(launchArgsFor(false, true, "pt-BR")).not.toContain("--no-sandbox");
    expect(launchArgsFor(false, false, "pt-BR")).toContain("--no-sandbox");
  });

  test("the page context gets the locale and the header Playwright sends", () => {
    expect(localeContextOptions("pt-BR")).toEqual({
      locale: "pt-BR",
      extraHTTPHeaders: { "Accept-Language": "pt-BR,pt;q=0.9" },
    });
  });
});
