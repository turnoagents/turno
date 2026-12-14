import { createFileRoute, redirect } from "@tanstack/react-router";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";

/**
 * Client channels moved to Conexões › Mensagens › Empresa, where the design puts the company's
 * numbers next to the personal ones. The old admin address stays as a redirect; the page it lands
 * on asks the server for the administrator permission again.
 */
export const Route = createFileRoute("/_authed/admin/client-channels")({
  beforeLoad: async ({ context }) => {
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities && workspaceModeOf(capabilities) !== "company")
      throw redirect({ to: "/admin", replace: true });
    throw redirect({
      to: "/connections",
      search: { tab: "messages", scope: "company" },
      replace: true,
    });
  },
});
