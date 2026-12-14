import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AccountsPanel,
  type AccountsPanelState,
} from "@/components/accounts/accounts-panel";
import {
  ModelAllowlistSection,
  ModelChoiceSection,
  ModelUsageSection,
} from "@/components/admin/controls/model-sections";
import { DefaultModelSection } from "@/components/admin/controls/provider-models";
import { PageSection } from "@/components/layout/page-shell";
import { ImportScreen } from "@/components/settings/import/import-screen";
import {
  EmbeddedSettings,
  SettingsPage,
  useSettingsSearch,
} from "@/components/settings/settings-page";
import { useSettingsPagesNav } from "@/components/settings/settings-sidebar";
import { SettingsSection } from "@/components/settings/settings-template";
import { Button } from "@/components/ui/button";
import { AdminUsagePage, PricesTab } from "@/components/usage/admin-usage";
import { MyUsagePage } from "@/components/usage/my-usage";
import { useIsMobile } from "@/hooks/use-mobile";
import { adminUsageQueryOptions } from "@/lib/usage/queries";

/**
 * AI accounts (/settings/ai): personal accounts first, followed by a "Company" ("Da empresa")
 * section for administrators in company workspace mode (company accounts and available models).
 */
export function AiSettingsPage() {
  const { t } = useTranslation();
  const router = useRouter({ warn: false });
  const nav = useSettingsPagesNav();
  const search = useSettingsSearch() as {
    add?: string | number;
  };
  const wantsAdd = String(search.add) === "1";
  const wantsCompanyAdd = nav.company && String(search.add) === "company";
  const [addingMe, setAddingMe] = useState(wantsAdd);
  const [addingCompany, setAddingCompany] = useState(wantsCompanyAdd);

  // A legacy redirect (`?scope=company&add=1`) changes the search after mount, so the sheet has to
  // follow the new `add` value as well as the initial one.
  useEffect(() => {
    if (wantsAdd) setAddingMe(true);
  }, [wantsAdd]);
  useEffect(() => {
    if (wantsCompanyAdd) setAddingCompany(true);
  }, [wantsCompanyAdd]);

  const clearAdd = () => {
    if (!router) return;
    const current = router.state.location.search as Record<string, unknown>;
    if (!("add" in current)) return;
    const { add: _add, ...rest } = current;
    void router.navigate({
      search: rest,
      to: router.state.location.pathname,
      replace: true,
    } as never);
  };
  const changeAddingMe = (next: boolean) => {
    setAddingMe(next);
    if (!next) clearAdd();
  };
  const changeAddingCompany = (next: boolean) => {
    setAddingCompany(next);
    if (!next) clearAdd();
  };

  return (
    <SettingsPage pageId="ai" title={t("AI accounts")}>
      <div id="contas">
        <AccountsSection
          adding={addingMe}
          onAddingChange={changeAddingMe}
          scope="me"
          title={t("Connected accounts")}
        />
      </div>
      {nav.company ? (
        <SettingsSection
          description={t("Company AI accounts and available models.")}
          id="empresa"
          title={t("Company")}
        >
          <div className="flex flex-col gap-8">
            <AccountsSection
              adding={addingCompany}
              onAddingChange={changeAddingCompany}
              scope="company"
              title={t("Company AI accounts")}
            />
            <DefaultModelSection />
            <PageSection title={t("Models your agents may use")}>
              <ModelAllowlistSection />
              <ModelChoiceSection />
              <ModelUsageSection team />
            </PageSection>
          </div>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

/**
 * Usage and spend (/settings/usage): personal usage first, followed by a "Company" ("Da empresa")
 * section for administrators (company usage and model prices).
 */
export function UsageSettingsPage() {
  const { t, i18n } = useTranslation();
  const nav = useSettingsPagesNav();
  const adminUsage = useQuery({
    ...adminUsageQueryOptions(),
    enabled: nav.company,
  });

  return (
    <SettingsPage pageId="usage" title={t("Usage and spend")}>
      <div id="uso">
        <EmbeddedSettings>
          <MyUsagePage />
        </EmbeddedSettings>
      </div>
      {nav.company ? (
        <SettingsSection
          description={t("Usage across the company, model prices and limits.")}
          id="empresa"
          title={t("Company")}
        >
          <div className="flex flex-col gap-8">
            <EmbeddedSettings>
              <AdminUsagePage />
            </EmbeddedSettings>
            {adminUsage.data ? (
              <PricesTab data={adminUsage.data} locale={i18n.language} />
            ) : null}
          </div>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

/**
 * Import (/settings/import): import conversations, agents and settings from other tools.
 */
export function ImportSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="import" title={t("Import")}>
      <div id="importar">
        <EmbeddedSettings>
          <ImportScreen />
        </EmbeddedSettings>
      </div>
    </SettingsPage>
  );
}

function AccountsSection({
  adding,
  onAddingChange,
  scope,
  title,
}: {
  adding: boolean;
  onAddingChange: (adding: boolean) => void;
  scope: "me" | "company";
  title: string;
}) {
  const { t } = useTranslation();
  const phone = useIsMobile();
  const [panelState, setPanelState] = useState<AccountsPanelState>("loading");
  const canAdd = panelState === "ready" || panelState === "empty";
  const add = (
    <Button
      className="h-[30px] rounded-[8px] text-[13px] font-medium"
      onClick={() => onAddingChange(true)}
      size="sm"
      type="button"
      variant="secondary"
    >
      {t("+ Add account")}
    </Button>
  );
  const showTitleAdd = Boolean(!phone && canAdd);
  return (
    <SettingsSection action={showTitleAdd ? add : undefined} title={title}>
      <AccountsPanel
        add={
          phone && canAdd ? <span className="mt-3 flex">{add}</span> : undefined
        }
        addOnPage={showTitleAdd}
        adding={adding}
        onAddingChange={onAddingChange}
        onStateChange={setPanelState}
        scope={scope}
      />
    </SettingsSection>
  );
}
