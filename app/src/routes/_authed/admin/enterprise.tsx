import { IconArrowBackUp } from "@tabler/icons-react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { UnavailableState } from "@/components/layout/unavailable";
import { Button } from "@/components/ui/button";
import { SettingsPage } from "@/components/settings/settings-page";

/**
 * The old Enterprise controls page, kept as a signpost.
 *
 * Its sections now sit beside what they govern: Permissions, Models, Identity providers, Computers,
 * Plugins, Automatic learning and Audit. An old link or bookmark used to land on the Admin overview
 * with no word about it (#384, N8) — the same "a link that does nothing" the overview's own cards
 * were fixed for (#376, D09). The person is told where the sections went and given the way back.
 */
export const Route = createFileRoute("/_authed/admin/enterprise")({
  component: EnterpriseMoved,
});

function EnterpriseMoved() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <SettingsPage
      description={t(
        "Manage settings that apply to everyone and every agent in this deployment.",
      )}
      title={t("Enterprise")}
    >
      <UnavailableState title={t("Enterprise has moved")}>
        {t(
          "This page no longer exists. The enterprise controls now sit beside what they govern in Administration: permissions, models, identity providers, computers, plugins, automatic learning and audit.",
        )}
      </UnavailableState>
      <Button
        className="mt-4"
        onClick={() => void navigate({ to: "/admin" })}
        type="button"
        variant="secondary"
      >
        <IconArrowBackUp aria-hidden="true" />
        {t("Back to Administration")}
      </Button>
    </SettingsPage>
  );
}
