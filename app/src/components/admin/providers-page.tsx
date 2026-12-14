import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AccountsPanel } from "@/components/accounts/accounts-panel";
import {
  ModelAllowlistSection,
  ModelChoiceSection,
  ModelUsageSection,
} from "@/components/admin/controls/model-sections";
import { DefaultModelSection } from "@/components/admin/controls/provider-models";
import { PageSection } from "@/components/layout/page-shell";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import { availableModelsQueryOptions } from "@/lib/models/queries";

/**
 * Admin, Providers: the company's AI accounts first, then which models they serve, then what Bots
 * ran on. The accounts are the way in: an admin signs in with a plan or pastes a key, and the
 * models below are read from those accounts and grouped by provider. The installation's own AI,
 * the older directory, is the collapsed section at the end, for whoever runs without an account.
 *
 * One person on their own machine is offered every model the accounts list, so there is nothing to
 * allow and no allowlist is shown. A team picks among the models an admin allows here.
 */
export function ProvidersPage() {
  const { t } = useTranslation();
  const available = useQuery(availableModelsQueryOptions());
  const team = available.data?.exposure === "allowed";
  const [adding, setAdding] = useState(false);
  return (
    <SettingsPage
      description={t(
        "Connect the AI accounts your agents use, then choose the models.",
      )}
      title={t("Company AI accounts")}
    >
      <PageSection
        action={
          <Button onClick={() => setAdding(true)} size="sm" type="button">
            {t("+ Add account")}
          </Button>
        }
        className="mt-6"
        description={t(
          "Sign in with a plan or paste a key. Agents use these accounts when a person has none of their own.",
        )}
        title={t("Accounts")}
      >
        <div className="mt-4">
          <AccountsPanel
            addOnPage
            adding={adding}
            onAddingChange={setAdding}
            scope="company"
          />
        </div>
      </PageSection>
      <DefaultModelSection />
      <ModelChoiceSection />
      {team ? <ModelAllowlistSection /> : null}
      <ModelUsageSection team={team} />
    </SettingsPage>
  );
}
