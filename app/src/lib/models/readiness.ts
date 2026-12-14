import { useQuery } from "@tanstack/react-query";
import { accountProvidersQueryOptions } from "@/lib/accounts/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  deploymentCapabilitiesQueryOptions,
  workspaceModeOf,
} from "@/lib/deployment/queries";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";

/**
 * WHETHER AN AGENT CAN ACTUALLY RUN HERE, ONCE (#560).
 *
 * The catalogue's `usable` is the server's answer to "can a run start?" — the installation's key, a
 * connected account with a model, or a plan that runs a whole Bot. A catalogue that only carries the
 * configured default says false, which is exactly the deployment the production test found: the app
 * promised the company's AI and nothing served it.
 *
 * ONE HOOK, SO THE BANNER, THE COMPOSER AND THE ACCOUNTS TAB CANNOT DISAGREE. It reads the session
 * (for who is asking) and the model list the app already loads. The providers list is asked only in
 * the broken state and only for a member, to know whether their own account is on offer; a working
 * deployment never pays for it.
 */
export function useAiReadiness() {
  const user = useQuery(currentUserQueryOptions());
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  /*
   * AN ACCOUNT WHOSE LISTING DID NOT COME BACK IS NOT A MISSING ACCOUNT. Right after Turno opens,
   * the providers can take longer than the server waits, and the catalogue says `usable: false`
   * with every account still in its column: the app told a person with four accounts to connect
   * one. The catalogue asks again by itself until the listings arrive.
   */
  const connected =
    catalogue.data?.accounts?.some((account) => !account.needsReconnect) ===
    true;
  const missing =
    catalogue.data?.usable === false && !connected && Boolean(user.data?.role);
  const admin = user.data?.role === "admin";
  /*
   * Personal edition and Solo workspaces have no company AI pool (#437): the administrator is the
   * sole owner, so "Add account" must open their personal scope rather than an empty company pool.
   * When capabilities have not loaded yet, default to company for admins (matching `workspaceModeOf`).
   */
  const companyScope =
    admin &&
    (capabilities.data?.edition ?? "team") === "team" &&
    workspaceModeOf(capabilities.data) === "company";
  const providers = useQuery({
    ...accountProvidersQueryOptions("me"),
    enabled: missing && !admin,
  });

  return {
    /** The session and the catalogue are both in. */
    known: Boolean(user.data?.role) && catalogue.data !== undefined,
    /** No model can run here. */
    missing,
    admin,
    /** Whether "Add account" should open the company scope (false in personal/solo, #437). */
    companyScope,
    /** The deployment's administrator, by display name. Null when the server found none. */
    adminName: user.data?.adminName ?? null,
    /** A member may add their own account here; false when the administrator turned it off. */
    canAddPersonal:
      providers.data?.some((provider) => provider.available) === true,
  };
}
