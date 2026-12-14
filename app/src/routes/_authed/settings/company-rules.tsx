import { createFileRoute, redirect } from "@tanstack/react-router";
import { CompanyRulesSettingsPage } from "@/components/settings/approvals-settings-page";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/** Settings › Company rules (#845): company administrator only. */
export const Route = createFileRoute("/_authed/settings/company-rules")({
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
  component: CompanyRulesSettingsPage,
});
