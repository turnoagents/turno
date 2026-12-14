import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { PeopleSettingsPage } from "@/components/settings/people-access-settings-page";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Settings › People (#845): company administrator only.
 * Legacy `?tab=lista|permissoes|login` redirect automatically inside SettingsPage.
 */
export const Route = createFileRoute("/_authed/settings/people")({
  validateSearch: z.object({
    scope: z.string().optional(),
    tab: z.string().optional(),
  }),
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
  component: PeopleSettingsPage,
});
