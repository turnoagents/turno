import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP_DIR = join(import.meta.dir, "..");

describe("task 66 (#790): sign-in card and form UX fixes + pt-BR translations", () => {
  test("SignInCard offers a direct Decline button and avoids repeating declined text", () => {
    const source = readFileSync(
      join(APP_DIR, "src/lib/copilot/sign-in-tool.tsx"),
      "utf8",
    );
    expect(source).toContain("cancelSignInMutationOptions");
    expect(source).toContain('t("Open private sign-in")');
    expect(source).toContain('t("Decline")');
    expect(source).toContain("onClick={() => cancel.mutate(requestId)}");
    // Declined state must not duplicate the ToolLine label with outcome.result
    expect(source).toContain(
      "!running && !outcome.declined && (outcome.result ?? outcome.reason)",
    );
  });

  test("SignInForm supports in-place browser opening and avoids navigating away from chat dialog", () => {
    const source = readFileSync(
      join(APP_DIR, "src/components/passwords/sign-in-form.tsx"),
      "utf8",
    );
    expect(source).toContain("onOpenBrowser?: (botId: string) => void");
    expect(source).toContain('target={inDialog ? "_blank" : undefined}');
    expect(source).toContain(
      'rel={inDialog ? "noopener noreferrer" : undefined}',
    );
    expect(source).toContain('t("Open the agent\'s browser")');
    expect(source).toContain('t("I\'ve signed in")');
    expect(source).toContain('t("Finishing…")');
    expect(source).toContain('t("Verification code")');
    expect(source).toContain('t("Cancel")');
  });

  test("the card and the form never log nor echo the typed secret", () => {
    const card = readFileSync(
      join(APP_DIR, "src/lib/copilot/sign-in-tool.tsx"),
      "utf8",
    );
    const form = readFileSync(
      join(APP_DIR, "src/components/passwords/sign-in-form.tsx"),
      "utf8",
    );
    for (const source of [card, form]) {
      // #790 risk: a password or code reaches neither the screen nor a log.
      expect(source).not.toMatch(/console\.(log|info|warn|error|debug)/);
    }
    expect(form).toContain('type="password"');
    // The state variable feeds the input's value, never the text of the page.
    expect(form).not.toMatch(/>\s*\{password\}\s*</);
    expect(form).toContain('onSettled: () => setPassword("")');
    // The card carries the request id and the site; no credential field reached it.
    expect(card).not.toMatch(/data\.(password|token|secret)/);
  });

  test("pt-BR.json contains all 23 previously missing keys plus #790 keys", () => {
    const raw = readFileSync(
      join(APP_DIR, "src/i18n/locales/pt-BR.json"),
      "utf8",
    );
    const dict = JSON.parse(raw) as Record<string, string>;
    const requiredKeys = [
      "Unknown",
      "{{count}} hidden",
      "Rename conversation…",
      "{{count}} conversation",
      "{{count}} agent",
      "{{count}} file",
      "{{count}} unread",
      "{{count}} results",
      "This document couldn't be opened here. Download it to see it.",
      "iPhone",
      "Android",
      "That file is no longer in the Trash, so it can't be put back.",
      "{{example}} means every Gmail tool. A target of *.example.com means every page on that site.",
      "{{count}} files",
      "It isn't answering right now.",
      "{{count}} sources",
      "{{count}} updated",
      "{{label}}, interrupted",
      "1 step interrupted",
      "{{count}} steps interrupted",
      "{{count}} interrupted",
      "This agent couldn't answer.",
      "Show everyone",
      "Open private sign-in",
      "Open the agent's browser",
      "Finishing…",
      "I've signed in",
      "This sign-in has ended.",
    ];
    for (const key of requiredKeys) {
      expect(typeof dict[key]).toBe("string");
      expect(dict[key]!.length).toBeGreaterThan(0);
    }
  });
});
