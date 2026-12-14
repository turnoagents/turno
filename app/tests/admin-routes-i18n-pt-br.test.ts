import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every Admin route must have a Portuguese translation for each `t()` key it draws.
 *
 * Static, per route, for the same reason the Capabilities/Connections test is: callback notices,
 * failed reads and server-only states would leave whole sentences out of a rendered fixture. A
 * missing key falls back to English in i18next, so this is the failure the browser would show
 * silently.
 */
const ptBR = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

const ROUTES: Record<string, string[]> = {
  "/admin": ["components/settings/settings-sidebar.tsx"],
  "/settings/company": [
    "routes/_authed/settings/company.tsx",
    "components/settings/company-overview-page.tsx",
  ],
  "/admin/credentials": [
    "routes/_authed/admin/credentials.tsx",
    "components/manage/credentials-page.tsx",
  ],
  "/admin/credentials/new": [
    "routes/_authed/admin/credentials_.new.tsx",
    "components/manage/new-credential-page.tsx",
  ],
  "/admin/boundaries": [
    "components/settings/settings-sidebar.tsx",
    "routes/_authed/admin/boundaries.tsx",
    "components/settings/limits-page.tsx",
  ],
  "/admin/boundaries/new": [
    "routes/_authed/admin/boundaries_.new.tsx",
    "components/boundaries/describe-rule.tsx",
    "components/boundaries/rule-preview.tsx",
    "components/boundaries/rule-reading.tsx",
    "components/boundaries/dry-run-changes.tsx",
  ],
  "/admin/boundaries/$index": [
    "routes/_authed/admin/boundaries_.$index.tsx",
    "components/boundaries/describe-rule.tsx",
    "components/boundaries/rule-preview.tsx",
    "components/boundaries/rule-reading.tsx",
    "components/boundaries/dry-run-changes.tsx",
  ],
  "/admin/approvals": [
    "routes/_authed/admin/approvals.tsx",
    "components/settings/approvals-settings-page.tsx",
    "components/approvals/team-settings.tsx",
    "components/admin/controls/people-learning.tsx",
    "components/approvals/shared-use-requests.tsx",
    "lib/plugins/shared-use.ts",
  ],
  "/admin/approvals/describe": [
    "routes/_authed/admin/approvals_.describe.tsx",
    "components/approvals/describe-rules.tsx",
    "components/boundaries/describe-rule.tsx",
    "components/boundaries/rule-reading.tsx",
  ],
  "/admin/approvals/guidance": [
    "routes/_authed/admin/approvals_.guidance.tsx",
    "components/approvals/guidance-backtest.tsx",
    "components/boundaries/rule-reading.tsx",
  ],
  "/admin/computers": [
    "routes/_authed/admin/computers.tsx",
    "components/manage/computers-page.tsx",
    "components/admin/controls/computer-sections.tsx",
    "components/admin/controls/network-describe.tsx",
  ],
  "/admin/plugins": [
    "routes/_authed/admin/plugins/index.tsx",
    "components/manage/plugins-list-page.tsx",
    "components/admin/controls/mcp-allowlist-section.tsx",
    "lib/plugins/provider-vocabulary.ts",
    "components/plugins/broker-directory.tsx",
  ],
  "/admin/plugins/$key": [
    "routes/_authed/admin/plugins/$key.tsx",
    "components/manage/plugin-page.tsx",
    "components/manage/plugin-bot-page.tsx",
    "components/manage/plugin-tool-page.tsx",
    "components/manage/describe-grants.tsx",
    "components/plugins/shared-approval-fields.tsx",
    "components/plugins/skipped-tools-notice.tsx",
    "components/plugins/brokered-account-row.tsx",
    "components/plugins/account-mode-dialog.tsx",
    "components/plugins/connection-fields.tsx",
    "lib/plugins/enablement-notes.ts",
  ],
  "/admin/plugins/arcade": [
    "routes/_authed/admin/plugins/arcade.tsx",
    "components/manage/broker-directory-page.tsx",
  ],
  "/admin/plugins/composio": [
    "routes/_authed/admin/plugins/composio.tsx",
    "components/manage/broker-directory-page.tsx",
  ],
  "/admin/providers": [
    "routes/_authed/admin/providers.tsx",
    "components/admin/controls/model-sections.tsx",
  ],
  "/admin/skills": [
    "routes/_authed/admin/skills.tsx",
    "components/manage/skills-page.tsx",
    "components/manage/skills-page.tsx",
  ],
  "/admin/skills/new": [
    "routes/_authed/admin/skills_.new.tsx",
    "components/manage/new-skill-page.tsx",
  ],
  "/admin/skills/$slug": [
    "routes/_authed/admin/skills_.$slug.tsx",
    "components/manage/skill-page.tsx",
  ],
  "/admin/learning": [
    "routes/_authed/admin/learning.tsx",
    "components/settings/learning-admin-page.tsx",
    "components/admin/controls/people-learning.tsx",
    "components/admin/controls/skill-sharing-section.tsx",
    "components/learning/learned-skill-dialog.tsx",
    "components/learning/proposal-dialog.tsx",
  ],
  "/admin/proactive": [
    "routes/_authed/admin/proactive.tsx",
    "components/settings/check-ins-page.tsx",
  ],
  "/admin/components": [
    "routes/_authed/admin/components/index.tsx",
    "components/settings/components-gallery-page.tsx",
    "routes/_authed/admin/components/$name.tsx",
    "lib/components/component-words.ts",
  ],
  "/admin/playground": ["routes/_authed/admin/playground.tsx"],
  "/admin/permissions/describe": [
    "routes/_authed/admin/permissions_.describe.tsx",
    "components/admin/controls/describe-capabilities.tsx",
    "components/boundaries/describe-rule.tsx",
    "components/boundaries/rule-reading.tsx",
  ],
  "/admin/audit": [
    "routes/_authed/admin/audit.tsx",
    "components/manage/audit-page.tsx",
    "components/admin/controls/recording-section.tsx",
    "components/audit/audit-filters.tsx",
    "components/audit/audit-table.tsx",
    "components/audit/audit-cells.tsx",
    "components/audit/ask-the-trail.tsx",
    "components/what-if/why-button.tsx",
  ],
  "/admin/what-if": [
    "routes/_authed/admin/what-if.tsx",
    "components/what-if/action-chips.tsx",
    "components/what-if/what-if-result.tsx",
    "components/what-if/why-button.tsx",
  ],
};

const CALL = /(?:(?<![\w])i18n\.t|(?<![\w])t)\(\s*"((?:[^"\\]|\\.)*)"/g;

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
