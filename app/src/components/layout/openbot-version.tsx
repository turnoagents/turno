import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";

/**
 * The OpenBot release the server runs, in tiny type: to the right of the person's name in the
 * default sidebar, and under it in the app's own frame. The server's own answer, so it names what
 * is deployed rather than what this bundle was built from.
 * Nothing at all when the server has no version to give, as in development.
 */
export function OpenBotVersion({
  className,
  always = false,
}: {
  className?: string;
  /**
   * Draw it on a single-person install too. Off by default: that release number is a build of the
   * server this Mac runs, not something the person can act on, and it sat in the account menu
   * under their name (#387). About and updates is where it belongs, and it asks for it.
   */
  always?: boolean;
}) {
  const { data: user } = useQuery(currentUserQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const version = user?.openbotVersion;
  if (!version) return null;
  if (!always && capabilities.data?.localEvaluation === true) return null;
  return (
    <span
      className={cn("block truncate tabular-nums", className)}
      data-slot="openbot-version"
    >
      {/^\d/.test(version) ? `v${version}` : version}
    </span>
  );
}
