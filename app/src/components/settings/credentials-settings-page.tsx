import { useTranslation } from "react-i18next";
import { CredentialsPage } from "@/components/manage/credentials-page";
import { PasswordsPage } from "@/components/passwords/passwords-page";
import {
  EmbeddedSettings,
  SettingsPage,
} from "@/components/settings/settings-page";
import { useSettingsPagesNav } from "@/components/settings/settings-sidebar";
import { SettingsSection } from "@/components/settings/settings-template";

/**
 * Passwords and logins (/settings/passwords): saved logins first, personal keys in the personal
 * edition, and a "Company" ("Da empresa") section for administrators in company workspace mode.
 */
export function PasswordsSettingsPage() {
  const { t } = useTranslation();
  const nav = useSettingsPagesNav();

  return (
    <SettingsPage pageId="passwords" title={t("Passwords and logins")}>
      <div id="senhas">
        <EmbeddedSettings>
          <PasswordsPage />
        </EmbeddedSettings>
        <p className="mt-3 text-[13px] text-text-muted">
          {t(
            "Choose Save to Passwords when you sign an agent in to a website.",
          )}
        </p>
      </div>

      {nav.edition === "personal" ? (
        <SettingsSection id="chaves" title={t("Keys")}>
          <EmbeddedSettings>
            <CredentialsPage />
          </EmbeddedSettings>
        </SettingsSection>
      ) : null}

      {nav.company ? (
        <SettingsSection
          description={t("Company keys and credentials shared with agents.")}
          id="empresa"
          title={t("Company")}
        >
          <EmbeddedSettings>
            <CredentialsPage secrets={false} />
          </EmbeddedSettings>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}
