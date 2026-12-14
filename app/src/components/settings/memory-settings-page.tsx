import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SkillsPage } from "@/components/manage/skills-page";
import { ComponentsGalleryPage } from "@/components/settings/components-gallery-page";
import { LearningPage } from "@/components/settings/learning-admin-page";
import { LearningSettingsPage } from "@/components/settings/learning-settings-page";
import {
  EmbeddedSettings,
  SettingsPage,
} from "@/components/settings/settings-page";
import { useSettingsPagesNav } from "@/components/settings/settings-sidebar";
import { SettingsSection } from "@/components/settings/settings-template";
import { Button } from "@/components/ui/button";

/**
 * Memory (/settings/memory): personal learning first, followed by a "Company" ("Da empresa")
 * section for administrators in company workspace mode.
 */
export function MemorySettingsPage() {
  const { t } = useTranslation();
  const nav = useSettingsPagesNav();

  return (
    <SettingsPage pageId="memory" title={t("Memory")}>
      <div id="aprendizado">
        <EmbeddedSettings>
          <LearningSettingsPage />
        </EmbeddedSettings>
      </div>
      {nav.company ? (
        <SettingsSection
          description={t("Automatic learning across company conversations.")}
          id="empresa"
          title={t("Company")}
        >
          <EmbeddedSettings>
            <LearningPage />
          </EmbeddedSettings>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

/**
 * Skills (/settings/skills): personal skills in personal edition, plus a "Company" ("Da empresa")
 * section for company administrators (company skills and UI components).
 */
export function SkillsSettingsPage() {
  const { t } = useTranslation();
  const nav = useSettingsPagesNav();
  const company = nav.edition === "team" && nav.admin;

  return (
    <SettingsPage pageId="skills" title={t("Skills")}>
      {nav.edition === "personal" ? (
        <div id="habilidades">
          <EmbeddedSettings>
            <SkillsPage />
          </EmbeddedSettings>
        </div>
      ) : null}
      {company ? (
        <SettingsSection
          description={t(
            "Company skills and UI components available to agents.",
          )}
          id="empresa"
          title={t("Company")}
        >
          <div className="flex flex-col gap-8">
            <EmbeddedSettings>
              <SkillsPage />
            </EmbeddedSettings>
            <div>
              <div className="mb-4 flex justify-end">
                <Button
                  render={(props) => <Link to="/admin/playground" {...props} />}
                  size="sm"
                  variant="secondary"
                >
                  {t("Playground")}
                </Button>
              </div>
              <EmbeddedSettings>
                <ComponentsGalleryPage />
              </EmbeddedSettings>
            </div>
          </div>
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}
