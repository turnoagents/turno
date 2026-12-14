import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { McpAllowlistSection } from "@/components/admin/controls/mcp-allowlist-section";
import { WhatIfPanel } from "@/components/admin/what-if-panel";
import { ApprovalSettings } from "@/components/approvals/settings";
import { TeamApprovalSettings } from "@/components/approvals/team-settings";
import { CheckInsPage } from "@/components/settings/check-ins-page";
import { LimitsPage } from "@/components/settings/limits-page";
import {
  EmbeddedSettings,
  SettingsPage,
} from "@/components/settings/settings-page";
import { SettingsSection } from "@/components/settings/settings-template";
import { TeamBotConsents } from "@/components/settings/team-bot-consents";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Approvals (/settings/approvals): the person's own approval settings.
 */
export function ApprovalsSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="approvals" title={t("Approvals")}>
      <div id="aprovacoes">
        <EmbeddedSettings>
          <ApprovalSettings />
          <TeamBotConsents />
        </EmbeddedSettings>
      </div>
    </SettingsPage>
  );
}

/**
 * Company rules (/settings/company-rules): company approval rules, limits and check-ins
 * presented as titled sections without tabs.
 */
export function CompanyRulesSettingsPage() {
  const { t } = useTranslation();
  const [testOpen, setTestOpen] = useState(false);

  return (
    <SettingsPage pageId="company-rules" title={t("Company rules")}>
      <SettingsSection
        description={t(
          "When agents must ask before they act across the company.",
        )}
        id="aprovacoes"
        title={t("Approval rules")}
      >
        <EmbeddedSettings>
          <TeamApprovalSettings />
        </EmbeddedSettings>
        <div className="mt-4">
          <Button
            render={(props) => (
              <Link to="/admin/approvals/describe" {...props} />
            )}
            size="sm"
            variant="secondary"
          >
            {t("Describe it in words")}
          </Button>
        </div>
      </SettingsSection>

      <SettingsSection
        description={t("Actions that no agent may take.")}
        id="limites"
        title={t("Limits")}
      >
        <EmbeddedSettings>
          <LimitsPage />
        </EmbeddedSettings>
        <div className="mt-4">
          <Button
            onClick={() => setTestOpen(true)}
            size="sm"
            variant="secondary"
          >
            {t("Test rule")}
          </Button>
        </div>
        <McpAllowlistSection />
      </SettingsSection>

      <SettingsSection
        description={t("How agents check in when something needs attention.")}
        id="acompanhamentos"
        title={t("Check-ins")}
      >
        <EmbeddedSettings>
          <CheckInsPage />
        </EmbeddedSettings>
      </SettingsSection>

      <Dialog onOpenChange={setTestOpen} open={testOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("Test a rule")}</DialogTitle>
            <DialogDescription>
              {t(
                "Ask what Turno would do if an agent took an action. Every control answers in the order Turno checks them, and you see which one decides.",
              )}
            </DialogDescription>
          </DialogHeader>
          <WhatIfPanel />
        </DialogContent>
      </Dialog>
    </SettingsPage>
  );
}
