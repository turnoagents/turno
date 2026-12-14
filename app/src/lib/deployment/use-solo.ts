import { useQuery } from "@tanstack/react-query";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";

/**
 * Whether this is one person on their own machine. In Solo the person is the owner of everything,
 * so a screen must never tell them to ask an administrator: there is nobody else to ask. Until the
 * capabilities have loaded it answers false, which keeps the company wording that is always true.
 */
export function useIsSolo(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  return capabilities !== undefined && workspaceModeOf(capabilities) === "solo";
}
