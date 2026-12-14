import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * #477 phase 1. The app takes the chat library (`@copilotkit/*`) from `app/src/lib/turno-chat`.
 * Biome refuses a direct import (biome.json, `noRestrictedImports`) and this test says the same
 * thing for what Biome does not read: `mock.module("@copilotkit/...")` and `Bun.resolveSync(...)`.
 *
 * The files that still import it directly are listed once, in biome.json. The list may only shrink:
 * a file that stops importing the library must leave it (the test fails on a stale entry), and a
 * file that starts importing it cannot join it without editing biome.json in the same diff.
 */

const root = join(import.meta.dir, "..", "..");
const ADAPTER = "app/src/lib/turno-chat/";
const PREVIEW_AMBIENT = "app/src/preview/copilotkit-real-v2.d.ts";
const SELF = "app/tests/turno-chat-adapter.test.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "generated") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

/** Code lines that name the library as a string; comments (`*`, `//`) may mention it freely. */
function importsLibrary(source: string): boolean {
  return source.split("\n").some((line) => {
    const code = line.trim();
    if (code.startsWith("*") || code.startsWith("//") || code.startsWith("/*"))
      return false;
    return /["'`]@copilotkit\//.test(code);
  });
}

function listedExceptions(): string[] {
  const config = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));
  const entry = config.overrides.find(
    (o: {
      includes: string[];
      linter?: { rules?: { style?: { noRestrictedImports?: unknown } } };
    }) =>
      o.linter?.rules?.style?.noRestrictedImports === "off" &&
      o.includes.every((p) => p.startsWith("app/")),
  );
  expect(entry, "biome.json lost the #477 exceptions override").toBeDefined();
  return entry.includes;
}

describe("the chat library is taken from the adapter", () => {
  const offenders = [
    ...walk(join(root, "app", "src")),
    ...walk(join(root, "app", "tests")),
  ]
    .map((p) => relative(root, p))
    .filter(
      (p) => !p.startsWith(ADAPTER) && p !== SELF && p !== PREVIEW_AMBIENT,
    )
    .filter((p) => importsLibrary(readFileSync(join(root, p), "utf8")))
    .sort();

  test("only the listed files import @copilotkit/* directly", () => {
    const listed = new Set(listedExceptions());
    const unlisted = offenders.filter((p) => !listed.has(p));
    expect(
      unlisted,
      'import it from "@/lib/turno-chat" instead; do not add to the list',
    ).toEqual([]);
  });

  test("the exceptions list has no stale entry", () => {
    const stale = listedExceptions().filter((p) => !offenders.includes(p));
    expect(
      stale,
      "remove these from biome.json: they no longer import it",
    ).toEqual([]);
  });

  test("the adapter only re-exports", () => {
    const adapter = readFileSync(join(root, ADAPTER, "index.ts"), "utf8");
    const code = adapter
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l));
    expect(code.join("\n")).not.toMatch(
      /\b(function|class|const|let|var|=>)\b/,
    );
  });

  test("the adapter names the client in Turno's words", async () => {
    const adapter = await import("@/lib/turno-chat");
    expect(typeof adapter.TurnoChatProvider).toBe("function");
    expect(typeof adapter.useTurnoChat).toBe("function");
    expect(adapter).not.toHaveProperty("CopilotKitProvider");
  });
});
