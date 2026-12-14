import { createFileRoute, redirect } from "@tanstack/react-router";
import { CompanyOverviewPage } from "@/components/settings/company-overview-page";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Settings › Overview, in the company scope (#358, page 9).
 *
 * Only an administrator of a team deployment has a company to look at; the personal edition and a
 * member are sent back to Settings, as the Admin pages were.
 */
export const Route = createFileRoute("/_authed/settings/company")({
  beforeLoad: async ({ context }) => {
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.edition === "personal")
      throw redirect({ to: "/settings" });
    const user = await context.queryClient
      .ensureQueryData(currentUserQueryOptions())
      .catch(() => undefined);
    if (user?.role !== "admin") throw redirect({ to: "/settings" });
  },
  component: CompanyOverviewPage,
});
