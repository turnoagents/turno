import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * #121: a build with no tenant package of its own speaks Portuguese.
 *
 * The Turno's language is Brazilian Portuguese. A build without `TENANT_PACKAGE_DIR` used to take
 * `examples/fintech`, whose tenant package names no locale, and the generator's fallback was "en" —
 * so the app opened in English with `<html lang="en">`, for a customer nobody had chosen. The
 * default is now `examples/personal` (#16 B1), which says `default_locale: pt-BR` and is the same
 * package the server falls back to, so the app and the server agree on the words and the language.
 * The generator also treats a mark that names no locale as pt-BR rather than as English.
 *
 * The other half is that a person who chose English keeps it: the browser's stored choice is read
 * before the deployment's default, so the default only decides for somebody who never chose.
 */

// `app/tests` → the repository root, where `scripts/` lives.
const projectRoot = join(import.meta.dir, "..", "..");
const generator = join(projectRoot, "scripts", "generate-app-config.ts");
const generated = join(
  projectRoot,
  "app",
  "src",
  "lib",
  "generated",
  "application-config.ts",
);

let workdir = "";

beforeAll(() => {
  workdir = mkdtempSync(join(tmpdir(), "locale-default-"));
});

afterAll(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
});

/**
 * Runs the real generator against a package directory, and reads the locale it wrote.
 *
 * THE GENERATED FILE IS PUT BACK AS A BUILD WITH NO PACKAGE NAMED WOULD LEAVE IT, WHICHEVER PACKAGE
 * THIS RUN ASKED FOR. The generator writes `app/src/lib/generated/application-config.ts` inside the
 * repository, and this file runs it three times with three different packages — the last of them an
 * English one. Left behind, `"defaultLocale": "en"` is what the next reader gets: the case below
 * imports `@/i18n`, which reads that file, and expected pt-BR while receiving the English package
 * this helper had just asked for. It passed alone only when a build had regenerated the file in
 * between, which is why the whole suite failed it once and not twice (#146).
 *
 * The file is restored by running the same generator with no `TENANT_PACKAGE_DIR` — the exact state
 * `prebuild` and `pretypecheck` leave — rather than writing back a copy taken at import time, which
 * could itself be whatever an earlier, interrupted run left there.
 */
function localeFrom(packageDirectory: string | undefined): string {
  const generate = (directory: string | undefined): string => {
    const env: Record<string, string | undefined> = { ...process.env };
    if (directory === undefined) delete env.TENANT_PACKAGE_DIR;
    else env.TENANT_PACKAGE_DIR = directory;
    const result = Bun.spawnSync(["bun", generator], {
      cwd: projectRoot,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0)
      throw new Error(
        `generate-app-config failed: ${result.stderr.toString().slice(0, 400)}`,
      );
    const written = readFileSync(generated, "utf8");
    const match = /"defaultLocale":\s*"([^"]+)"/.exec(written);
    if (!match) throw new Error(`no defaultLocale in ${written.slice(0, 200)}`);
    return match[1] as string;
  };
  try {
    return generate(packageDirectory);
  } finally {
    generate(undefined);
  }
}

/**
 * The `empresa` package with a different `brand.yaml`.
 *
 * The generator loads all five files, so a package that is only a brand is not one. Copying the
 * real package and replacing the one file under test keeps everything else — agents, channels,
 * model, knowledge — exactly as a deployment would have it.
 */
function packageWith(name: string, brand: string): string {
  const directory = join(workdir, name);
  cpSync(join(projectRoot, "examples", "empresa"), directory, {
    recursive: true,
  });
  writeFileSync(join(directory, "brand.yaml"), brand);
  return directory;
}

/** A tenant package whose brand says nothing about a locale. */
function silentPackage(): string {
  return packageWith(
    "silent",
    ["tenant:", "  id: silencioso", "  product_name: Turno", ""].join("\n"),
  );
}

/** A tenant package that asks for English on purpose. */
function englishPackage(): string {
  return packageWith(
    "english",
    [
      "tenant:",
      "  id: ingles",
      "  product_name: Turno",
      "default_locale: en",
      "",
    ].join("\n"),
  );
}

test("a build with no tenant package opens in pt-BR", () => {
  expect(localeFrom(undefined)).toBe("pt-BR");
}, 60_000);

test("a mark that names no locale opens in pt-BR, not in English", () => {
  expect(localeFrom(silentPackage())).toBe("pt-BR");
}, 60_000);

test("a mark that asks for English still gets English", () => {
  expect(localeFrom(englishPackage())).toBe("en");
}, 60_000);

test("the person's own choice wins over the deployment's default", async () => {
  /*
   * The stored choice is read first in `initialLocale`, so somebody who picked English on a
   * Portuguese deployment stays in English. This is the app's own resolver, exercised with a
   * browser that has a choice saved.
   *
   * THE EXPECTATION COMES FROM THE BUILD, NOT FROM A LITERAL `pt-BR`. `@/i18n` is loaded by the
   * suite preload, before any test file runs, so `appConfig` is fixed at that moment and reading the
   * generated file again here would not change it. Asserting the literal made this case depend on
   * what a previous run had left in `app/src/lib/generated/application-config.ts` — the English
   * package this same file generates as its third case (#146). What this case is about is the
   * PRECEDENCE: a stored choice wins, and with nothing stored the deployment's own default decides.
   * The default being pt-BR for a build that names no package is proved by the first case, which
   * asks the generator directly.
   */
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    const { appConfig } = await import("@/lib/generated/application-config");
    const buildDefault = appConfig.brand.defaultLocale;
    // A build whose config says nothing sensible is a failed build, not a passing test.
    expect(["en", "pt-BR"]).toContain(buildDefault);

    window.localStorage.setItem("openbot.locale", "en");
    const { initialLocale } = await import("@/i18n");
    expect(initialLocale()).toBe("en");
    window.localStorage.removeItem("openbot.locale");
    // With nothing saved, the deployment's default decides — whatever this build was generated with.
    expect(initialLocale()).toBe(buildDefault);
  } finally {
    GlobalRegistrator.unregister();
  }
});
