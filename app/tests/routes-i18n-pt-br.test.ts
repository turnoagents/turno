import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The Portuguese catalogue must cover every `t()` key Capabilities and Connections draw.
 *
 * STATIC ON PURPOSE. A route can have a state only the server reaches — a callback notice, a failed
 * connection, a skill that belongs to somebody else — and rendering one fixture would leave those
 * keys uncovered. Reading the route's own sources keeps the check beside the files that own the
 * sentence, and fails the route that forgot its translation rather than a later screenshot.
 *
 * A missing key in i18next falls back to the English key, so this is the failure the browser would
 * otherwise show silently.
 */
const ptBR = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

const ROUTES: Record<string, string[]> = {
  "/capabilities": [
    "routes/_authed/_app/capabilities.index.tsx",
    "components/capabilities/capabilities-shell.tsx",
    "components/connections/free-apps.tsx",
  ],
  "/capabilities/skills": [
    "routes/_authed/_app/capabilities.skills.tsx",
    "components/skills/new-skill.tsx",
    "components/skills/edit-skill.tsx",
    "components/skills/skill-fields.tsx",
    "components/skills/skill-tools.tsx",
    "components/skills/skill-agents.tsx",
  ],
  "/capabilities/memory": [
    "routes/_authed/_app/capabilities.memory.tsx",
    "components/memory/memories.tsx",
  ],
  "/connections": [
    "routes/_authed/_app/connections.index.tsx",
    "components/connections/connections-messages.tsx",
    "components/connections/connections-tabs.tsx",
    "components/delivery/messages-personal.tsx",
    "components/delivery/client-channels-page.tsx",
    "components/connections/free-apps.tsx",
    "components/routines/routines-connection-page.tsx",
  ],
  "/connections/$key": [
    "routes/_authed/_app/connections.$key.tsx",
    "components/connections/identity-connection-page.tsx",
    "components/settings/linked-accounts.tsx",
    "components/settings/github-repositories.tsx",
    "components/settings/github-sources.tsx",
  ],
  "delivered file": [
    "components/files/delivered-file-card.tsx",
    "components/files/delivered-file-panel.tsx",
  ],
  "/onboarding": [
    "routes/_authed/onboarding.tsx",
    "components/first-run/first-run.tsx",
    "components/first-run/welcome-step.tsx",
    "components/first-run/ai-step.tsx",
    "components/first-run/agent-step.tsx",
    "components/first-run/stage.tsx",
    "lib/first-run/areas.ts",
  ],
  "/settings (first steps)": ["components/settings/profile-settings.tsx"],
  "/settings/ai": [
    "routes/_authed/settings/ai.tsx",
    "components/accounts/accounts-panel.tsx",
    "components/accounts/provider-picker.tsx",
    "components/accounts/key-form.tsx",
    "components/accounts/subscription-flow.tsx",
    "components/accounts/add-flow.tsx",
    /*
     * The two plan screens. The Claude one was never in this scan, and the xAI one is new: a missing
     * key there falls back to English silently, which is the failure this file exists to catch (the
     * CEO read one on 14/11).
     */
    "components/accounts/claude-code-accounts.tsx",
    "components/accounts/gemini-plan-accounts.tsx",
    "components/accounts/grok-accounts.tsx",
    "lib/accounts/catalogue.ts",
  ],
  "/settings/usage": [
    "routes/_authed/settings/usage.tsx",
    "components/usage/my-usage.tsx",
    "components/usage/parts.tsx",
    "components/usage/month-select.tsx",
  ],
  "/admin/usage": [
    "routes/_authed/admin/usage.tsx",
    "components/usage/admin-usage.tsx",
  ],
  "agent page limit": ["components/usage/agent-budget-card.tsx"],
  "/settings/setup": [
    "components/setup/setup-checklist.tsx",
    "components/setup/translate-detail.ts",
    "routes/_authed/settings/setup.tsx",
  ],
  "/settings/notifications": [
    "components/settings/check-ins.tsx",
    "components/settings/update-routing.tsx",
    "components/settings/devices.tsx",
  ],
  "/settings/browsers": [
    "components/settings/browsers/browser-sections.tsx",
    "components/settings/browsers/this-browser.tsx",
    "components/settings/browsers/connected-browsers.tsx",
    "components/recorder/recorder-collects.tsx",
  ],
  "/settings/passwords": ["components/passwords/passwords-page.tsx"],
  "/settings/people": [
    "routes/_authed/settings/people.tsx",
    "components/settings/people-access-settings-page.tsx",
    "components/admin/people-settings.tsx",
    "components/admin/waitlist-settings.tsx",
    "components/admin/permissions-settings.tsx",
    "components/admin/controls/capabilities-section.tsx",
    "components/admin/identity-providers-settings.tsx",
    "components/admin/controls/sign-in-section.tsx",
  ],
  "pt-BR gaps": [
    "components/responsibilities/triggers.tsx",
    "components/needs-you/board.tsx",
    "routes/_authed/_app/channel/new.tsx",
  ],
};

const CALL = /(?<![\w.])(?:i18n\.)?t\(\s*"((?:[^"\\]|\\.)*)"/g;

test.each(Object.entries(ROUTES))(
  "%s has a pt-BR translation for every t() key it draws",
  (_route, files) => {
    const missing: string[] = [];
    for (const file of files) {
      const source = readFileSync(
        join(import.meta.dir, "../src", file),
        "utf8",
      );
      for (const match of source.matchAll(CALL)) {
        let key = match[1] ?? "";
        try {
          key = JSON.parse(`"${key}"`) as string;
        } catch {
          // A malformed literal is a source error; the raw text is still a useful failure.
        }
        if (key && !(key in ptBR)) missing.push(`${file}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  },
);
