import { queryOptions, useQuery } from "@tanstack/react-query";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";

/**
 * The Turno account this Mac uses (#391). It is not a server connection: the account identifies
 * the person and is read from the desktop app, which keeps it on this computer. Nothing here asks
 * the local server, because the identity never enters it (review point 3).
 */
export type LinkedAccount = {
  id: string;
  email: string;
  name: string;
};

export type AccountState =
  | { linked: true; account: LinkedAccount }
  | { linked: false; account: null };

export const accountKeys = {
  all: ["account"] as const,
};

/**
 * Whether this Mac is signed in to a Turno account, and which. Answered by the desktop app's own
 * `account` command: no route, no dev-actor, and a browser reads as not linked. A failure to ask
 * is not linked rather than an error, which is what an older app answered.
 */
export function accountQueryOptions() {
  return queryOptions({
    queryKey: accountKeys.all,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<AccountState> => {
      if (desktopShell() === null) return { linked: false, account: null };
      try {
        const body = await invokeDesktop<{
          linked?: unknown;
          identity?: { id?: unknown; email?: unknown; name?: unknown } | null;
        } | null>("account");
        const identity = body?.identity;
        if (
          body?.linked !== true ||
          !identity ||
          typeof identity.id !== "string" ||
          typeof identity.email !== "string"
        ) {
          return { linked: false, account: null };
        }
        return {
          linked: true,
          account: {
            id: identity.id,
            email: identity.email,
            name:
              typeof identity.name === "string" && identity.name.trim() !== ""
                ? identity.name
                : identity.email,
          },
        };
      } catch {
        return { linked: false, account: null };
      }
    },
  });
}

/**
 * The name the account menu shows for the person on this Mac.
 *
 * The order the brief gives (#387): the linked Turno account's name; then the name the person set
 * in their profile, when it says something the e-mail does not; and only then "Este Mac". The
 * local server's own single person is created with the development e-mail as both fields, so a
 * name equal to the e-mail is not a name — that is what would put `dev@openbot.local` on screen.
 */
export function useAccountLabel(
  profile: { name?: string | null; email?: string } | null | undefined,
  fallback: string,
): { label: string; linked: boolean } {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const account = useQuery({
    ...accountQueryOptions(),
    enabled: capabilities.data?.localEvaluation === true,
  });
  // A browser, or a server deployment: there is no Mac to name, so the caller's own label stays.
  if (desktopShell() === null || capabilities.data?.localEvaluation !== true) {
    return {
      label: profile?.name?.trim() || profile?.email || fallback,
      linked: false,
    };
  }
  if (account.data?.linked === true) {
    return { label: account.data.account.name, linked: true };
  }
  const named = profile?.name?.trim();
  const email = profile?.email?.trim();
  const ownName =
    named && named !== email && !named.endsWith("@openbot.local")
      ? named
      : null;
  return { label: ownName ?? fallback, linked: false };
}
