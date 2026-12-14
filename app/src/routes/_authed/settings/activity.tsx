import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { ActivitySettingsPage } from "@/components/settings/activity-settings-page";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Settings › Activity (#358, page 7).
 *
 * `bot` narrows the trail to one Bot, which is how a Bot's own Activity links here; the company
 * tabs add `scope=company&tab=registro`. A team deployment answers the trail from an admin route,
 * so this page is an administrator's there; the personal edition has nobody else.
 */
export const Route = createFileRoute("/_authed/settings/activity")({
  validateSearch: z.object({
    bot: z.string().optional(),
    scope: z.string().optional(),
    tab: z.string().optional(),
  }),
  beforeLoad: async ({ context }) => {
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.edition === "personal") return;
    const user = await context.queryClient
      .ensureQueryData(currentUserQueryOptions())
      .catch(() => undefined);
    if (user?.role !== "admin") throw redirect({ to: "/settings" });
  },
  component: ActivitySettingsPage,
});
