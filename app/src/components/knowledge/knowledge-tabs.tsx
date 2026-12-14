import { useQuery } from "@tanstack/react-query";
import {
  deploymentCapabilitiesQueryOptions,
  offersHermesLearning,
  offersMemory,
} from "@/lib/deployment/queries";

/**
 * Whether Knowledge shows Documentos · Memórias: both editions have memory (#547) and Hermes
 * learning shows it too; an edition with neither keeps Documents as the whole page.
 */
export function useKnowledgeTabsVisible(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  // Hermes learning shows the Memories tab on every edition, and so does memory (#547).
  return !(!offersHermesLearning(capabilities) && !offersMemory(capabilities));
}
