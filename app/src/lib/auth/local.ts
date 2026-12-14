import { useQuery } from "@tanstack/react-query";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Whether this window is the single-person install: Turno running on this Mac, with no sign-in of
 * its own. The same flag that hides Sign out, read here so the account menu can name the Mac and
 * offer the Turno account instead of a local one (#387).
 *
 * Off until the deployment has said, so the menu never shows the wrong name for a frame.
 */
export function useLocalEvaluation(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.localEvaluation === true;
}

/** The Turno deployment the desktop signs in to, as the menu offers it by default. */
export const DEFAULT_TURNO_ACCOUNT = "https://app.turnoagents.com";
