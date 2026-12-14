import { createFileRoute, redirect } from "@tanstack/react-router";
import { InvitationsSettingsPage } from "@/components/settings/people-access-settings-page";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/** Settings › Invitations (#845): company administrator only. */
export const Route = createFileRoute("/_authed/settings/invitations")({
  beforeLoad: async ({ context }) => {
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.edition !== "team") throw redirect({ to: "/settings" });
    const user = await context.queryClient
      .ensureQueryData(currentUserQueryOptions())
      .catch(() => undefined);
    if (user?.role !== "admin") throw redirect({ to: "/settings" });
  },
  component: InvitationsSettingsPage,
});
