import { IconCoin } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { SettingsPage } from "@/components/settings/settings-page";
import { SettingsEmpty } from "@/components/settings/settings-template";
import { buttonVariants } from "@/components/ui/button";
import { businessLinks } from "@/lib/openbot-for-business";

/**
 * Plan and billing (/settings/billing) — new flat Settings item (#845, CEO 14/12).
 *
 * Uses SettingsEmpty without inventing plans, prices or invoices; the secondary button opens the
 * official Turno sales link in the user's language.
 */
export function BillingSettingsPage() {
  const { t, i18n } = useTranslation();
  const links = businessLinks(i18n.language);

  return (
    <SettingsPage pageId="billing" title={t("Plan and billing")}>
      <div id="plano">
        <SettingsEmpty
          action={
            <a
              className={buttonVariants({
                variant: "secondary",
                size: "sm",
                className: "h-[30px] rounded-[8px] text-[13px] font-medium",
              })}
              href={links.sales}
              rel="noreferrer"
              target="_blank"
            >
              {t("Talk to us")}
            </a>
          }
          description={t(
            "Your plan, invoices and payment method will show up here.",
          )}
          icon={<IconCoin />}
          title={t("Plan and billing")}
        />
      </div>
    </SettingsPage>
  );
}
