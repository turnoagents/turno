import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SettingsPage } from "@/components/settings/settings-page";
import { FirstDayChecklist } from "@/components/setup/first-day-checklist";
import { SetupChecklist } from "@/components/setup/setup-checklist";
import { Button } from "@/components/ui/button";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { mayOpenSetup } from "@/lib/setup/queries";

/**
 * Settings → Setup: the setup checklist, where an admin checks what OpenBot has and still needs. Its
 * fixes say "set this, then restart OpenBot", so this is where they come back to check again.
 *
 * For an admin, and for the one person running OpenBot on their own machine. A member is sent to
 * General: they can't change any of it, and their admin sets it up.
 */
export const Route = createFileRoute("/_authed/settings/setup")({
  beforeLoad: async ({ context }) => {
    const [user, capabilities] = await Promise.all([
      context.queryClient.ensureQueryData(currentUserQueryOptions()),
      // A failed read means no local install is known of, so the role alone decides.
      context.queryClient
        .ensureQueryData(deploymentCapabilitiesQueryOptions())
        .catch(() => undefined),
    ]);
    if (!mayOpenSetup(user, capabilities)) throw redirect({ to: "/settings" });
  },
  component: SetupSettingsPage,
});

function SetupSettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const solo = useIsSolo();
  /*
   * #504: the tour is a Home surface, so this hands the request over as `?tour=1` and lets the Home
   * open it. It is here for the person who closed the celebration and later wants the tour again.
   */
  const tourAgain = (
    <Button
      render={<Link search={{ tour: "1" }} to="/" />}
      size="sm"
      variant="outline"
    >
      {t("See the tour again")}
    </Button>
  );
  // One person on their own machine sees the four things of the first day, not the server's rows.
  if (solo)
    return (
      <SettingsPage
        action={tourAgain}
        description={t(
          "Four steps to get your agents working. Each says where to do it.",
        )}
        title={t("Your first day")}
      >
        <FirstDayChecklist />
      </SettingsPage>
    );
  return (
    <SettingsPage
      action={tourAgain}
      description={t(
        "See what's ready and what still needs setting up. After you change a setting and restart Turno, check again here.",
      )}
      title={t("Getting started")}
    >
      <SetupChecklist openPage={(target) => navigate({ to: target.path })} />
    </SettingsPage>
  );
}
