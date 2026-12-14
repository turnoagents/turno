import { createFileRoute, redirect } from "@tanstack/react-router";
import { SkillsSettingsPage } from "@/components/settings/memory-settings-page";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";

/** Settings › Skills (#845): personal edition or company administrator. */
export const Route = createFileRoute("/_authed/settings/skills")({
  beforeLoad: async ({ context }) => {
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.edition === "personal") return;
    if (capabilities && workspaceModeOf(capabilities) !== "company")
      throw redirect({ to: "/settings" });
    const user = await context.queryClient
      .ensureQueryData(currentUserQueryOptions())
      .catch(() => undefined);
    if (user?.role !== "admin") throw redirect({ to: "/settings" });
  },
  component: SkillsSettingsPage,
});
