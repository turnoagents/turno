import { useTranslation } from "react-i18next";
import { BrowserSections } from "@/components/settings/browsers/browser-sections";
import { SettingsPage } from "@/components/settings/settings-page";
import { appConfig } from "@/lib/generated/application-config";

/** Connect the OpenBot Recorder in this browser, and see or disconnect every browser connected as you. */
export function BrowsersPage() {
  const { t } = useTranslation();
  return (
    <SettingsPage
      description={t(
        "Connect the {{product}} Recorder in this browser to teach your agents by doing a task yourself. What you record goes into your own Learning space.",
        { product: appConfig.brand.productName },
      )}
      title={t("Browsers")}
    >
      <BrowserSections />
    </SettingsPage>
  );
}
