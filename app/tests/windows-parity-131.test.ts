import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const APP_SRC = resolve(REPO_ROOT, "app/src");
const PT_BR_PATH = resolve(APP_SRC, "i18n/locales/pt-BR.json");
const HOOKS_NSH_PATH = resolve(
  REPO_ROOT,
  "desktop/src-tauri/windows/hooks.nsh",
);

/**
 * Justified cross-platform or explicitly dual-platform strings that legitimately mention "Mac".
 * Any new occurrence of "Mac" in en/pt-BR UI text outside this allowlist fails the test so
 * Windows users never see Mac-only phrasing by accident.
 */
const ALLOWED_MAC_UI_KEYS = new Set<string>([
  "Light, dark, or follow your Mac or computer.",
  "The beta runs on your computer (Mac or Windows).",
]);

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "locales") continue;
      walkTsFiles(full, out);
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("Task 131: Windows parity for remote access and cross-platform UI text", () => {
  test("pt-BR locale has no unjustified Mac references in English keys or Portuguese values", () => {
    const dict = JSON.parse(readFileSync(PT_BR_PATH, "utf8")) as Record<
      string,
      string
    >;
    const offenders: Array<{ key: string; value: string }> = [];
    for (const [key, value] of Object.entries(dict)) {
      if (ALLOWED_MAC_UI_KEYS.has(key)) continue;
      if (/\bMac\b/.test(key) || /\bMac\b/.test(value)) {
        offenders.push({ key, value });
      }
    }
    expect(offenders).toEqual([]);
  });

  test("app/src user-facing t() / i18n.t() strings have no unjustified Mac references", () => {
    const offenders: Array<{ file: string; key: string }> = [];
    const tCall = /\b(?:i18n\.)?t\(\s*"([^"]+)"/g;
    for (const file of walkTsFiles(APP_SRC)) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(tCall)) {
        const key = match[1];
        if (!key || ALLOWED_MAC_UI_KEYS.has(key)) continue;
        if (/\bMac\b/.test(key)) {
          offenders.push({ file, key });
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("Windows NSIS hooks add idempotent Private-only UDP firewall rules and remove them on uninstall", () => {
    const nsh = readFileSync(HOOKS_NSH_PATH, "utf8");
    expect(nsh).toContain("!macro NSIS_HOOK_POSTINSTALL");
    expect(nsh).toContain("!macro NSIS_HOOK_POSTUNINSTALL");
    expect(nsh).toContain(
      'netsh advfirewall firewall delete rule name="Turno Remote Access (UDP In)"',
    );
    expect(nsh).toContain(
      'netsh advfirewall firewall delete rule name="Turno Remote Access (UDP Out)"',
    );
    expect(nsh).toContain(
      'netsh advfirewall firewall add rule name="Turno Remote Access (UDP In)" dir=in action=allow program="$INSTDIR\\Turno.exe" protocol=UDP profile=private enable=yes',
    );
    expect(nsh).toContain(
      'netsh advfirewall firewall add rule name="Turno Remote Access (UDP Out)" dir=out action=allow program="$INSTDIR\\Turno.exe" protocol=UDP profile=private enable=yes',
    );
    // Must never open Public profile or TCP ports in the firewall hook
    expect(nsh).not.toMatch(/profile=public/i);
    expect(nsh).not.toMatch(/profile=any/i);
    expect(nsh).not.toMatch(/protocol=TCP/i);
  });
});
