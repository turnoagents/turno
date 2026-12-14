import { IconServer } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  InactiveComputersSection,
  NetworkSection,
} from "@/components/admin/controls/computer-sections";
import { ComputersPage } from "@/components/manage/computers-page";
import { BrowsersPage } from "@/components/settings/browsers-page";
import { PhoneSection } from "@/components/settings/phone";
import { PhoneAccessPage } from "@/components/settings/phone-access-page";
import {
  EmbeddedSettings,
  SettingsPage,
} from "@/components/settings/settings-page";
import { useSettingsPagesNav } from "@/components/settings/settings-sidebar";
import {
  SettingsEmpty,
  SettingsSection,
} from "@/components/settings/settings-template";
import { ThisComputerPage } from "@/components/settings/this-computer-page";
import { useNoBotComputers } from "@/lib/deployment/queries";

/**
 * Phone (/settings/phone): pairing, connected phones and remote access.
 */
export function PhoneSettingsPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage pageId="phone" title={t("Phone")}>
      <div id="celular">
        <EmbeddedSettings>
          <PhoneAccessPage />
        </EmbeddedSettings>
        <PhoneSection />
      </div>
    </SettingsPage>
  );
}

/**
 * Computer (/settings/computer): This computer (desktop only), Folders, Browsers, Agent computers
 * (personal edition) and a "Company" ("Da empresa") section for administrators.
 */
export function ComputerSettingsPage() {
  const { t } = useTranslation();
  const nav = useSettingsPagesNav();

  return (
    <SettingsPage pageId="computer" title={t("Computer")}>
      {nav.desktop ? (
        <SettingsSection id="este-computador" title={t("This computer")}>
          <EmbeddedSettings>
            <ThisComputerPage />
          </EmbeddedSettings>
        </SettingsSection>
      ) : null}

      <SettingsSection id="pastas" title={t("Folders")}>
        <p className="mb-3 rounded-[10px] border border-border-default bg-bg-muted/50 px-3 py-2 text-[13px] text-text-muted">
          {t(
            "Who releases a folder is you, on this computer. The administrator sees in the Log which folders were released, but not what is inside them.",
          )}
        </p>
        <ComputersPage only="folders" />
      </SettingsSection>

      <SettingsSection id="navegadores" title={t("Browsers")}>
        <EmbeddedSettings>
          <BrowsersPage />
        </EmbeddedSettings>
      </SettingsSection>

      {nav.edition === "personal" ? (
        <SettingsSection id="agentes" title={t("Agent computers")}>
          <ComputersPage only="agents" />
        </SettingsSection>
      ) : null}

      {nav.company ? (
        <SettingsSection
          description={t(
            "Company agent computers, network and released folders.",
          )}
          id="empresa"
          title={t("Company")}
        >
          <div className="flex flex-col gap-8">
            <CompanyComputers />
            <CompanyFolders />
          </div>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

function CompanyComputers() {
  const noComputers = useNoBotComputers();
  return (
    <EmbeddedSettings>
      <ComputersPage only="agents">
        {noComputers ? null : <InactiveComputersSection />}
        <NetworkSection />
      </ComputersPage>
    </EmbeddedSettings>
  );
}

const COMPANY_FOLDERS_SERVER_READY = false;

function CompanyFolders() {
  const { t } = useTranslation();
  if (COMPANY_FOLDERS_SERVER_READY) return null;
  return (
    <SettingsSection
      description={t(
        "The company records which folders each person released to their agents, with the folder's name and path — never its contents.",
      )}
      title={t("Folders released by people")}
    >
      <SettingsEmpty
        description={t(
          "This section arrives with the server change that records folder releases. Until then, each person manages their own folders under Folders.",
        )}
        icon={<IconServer />}
        title={t("Needs a server update")}
      />
    </SettingsSection>
  );
}
