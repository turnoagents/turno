import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { RecordingSection } from "@/components/admin/controls/recording-section";
import { AuditPage } from "@/components/manage/audit-page";
import {
  EmbeddedSettings,
  SettingsPage,
  useSettingsSearch,
} from "@/components/settings/settings-page";
import { useSettingsPagesNav } from "@/components/settings/settings-sidebar";
import { SettingsSection } from "@/components/settings/settings-template";

/**
 * Activity (/settings/activity): personal audit trail in personal edition, and a "Company"
 * ("Da empresa") section with the company log and recording/export controls for administrators.
 */
export function ActivitySettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const nav = useSettingsPagesNav();
  const search = useSettingsSearch() as {
    bot?: string;
  };
  const personal = nav.edition === "personal";
  /*
   * A team has only the company's trail (the old page forced the company scope there); the route
   * lets nobody but an administrator in, so the component follows the edition alone.
   */
  const company = nav.edition === "team";

  const clearBot = () =>
    navigate({
      to: "/settings/activity",
      search: ((current: Record<string, unknown>) => {
        const { bot: _bot, ...rest } = current;
        return rest;
      }) as never,
    });

  return (
    <SettingsPage pageId="activity" title={t("Activity")} width="wide">
      {personal ? (
        <div id="atividade">
          <EmbeddedSettings>
            <AuditPage
              ask
              bot={search.bot}
              description="See what your agents did, and which of their actions were allowed, blocked or didn't happen."
              layout="tab"
              onClearBot={clearBot}
            />
          </EmbeddedSettings>
        </div>
      ) : null}

      {company ? (
        <>
          <SettingsSection
            description={t("Company activity log and agent actions.")}
            id="empresa"
            title={t("Company")}
          >
            <EmbeddedSettings>
              <AuditPage
                ask
                bot={search.bot}
                layout="tab"
                onClearBot={clearBot}
              />
            </EmbeddedSettings>
          </SettingsSection>
          <SettingsSection
            description={t(
              "Recording and export controls for company activity.",
            )}
            id="gravacao"
            title={t("Recording and export")}
          >
            <EmbeddedSettings>
              <RecordingSection />
            </EmbeddedSettings>
          </SettingsSection>
        </>
      ) : null}
    </SettingsPage>
  );
}
