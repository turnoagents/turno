import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import i18n from "@/i18n";
import { type ClientOptions, tryClient } from "@/lib/client";
import { type BetaInvite, betaKeys, type InviteOutcome } from "./queries";

/**
 * The sentences this screen owns, in the reader's language.
 *
 * The server's refusal bodies carry a stable `error` code and a bilingual `message`; a code is not a
 * sentence and the two languages together are not one either. The code picks the sentence the
 * screen already knows, and the fallback covers a server that adds a refusal this version has not
 * met yet.
 */
async function invitationOutcome(
  path: string,
  options: ClientOptions,
  fallback: string,
): Promise<InviteOutcome> {
  const response = await tryClient(path, options);
  const body = (await response.json().catch(() => undefined)) as
    | (InviteOutcome & { error?: string })
    | undefined;
  if (response.ok && body) return body;
  const code = body?.error;
  if (code === "approval_unavailable")
    throw new Error(i18n.t("This deployment cannot send invitations."));
  if (code === "waitlist_entry_not_found")
    throw new Error(i18n.t("That waitlist entry no longer exists."));
  if (code === "invite_not_found")
    throw new Error(i18n.t("That invitation no longer exists."));
  /*
   * A 404 with no code is the route itself missing: a server older than the resend, not an address
   * that left the list. Saying the invitation no longer exists would send the admin looking for the
   * wrong thing.
   */
  if (response.status === 404)
    throw new Error(i18n.t("This deployment cannot send invitations."));
  throw new Error(i18n.t(fallback));
}

function invalidateBeta(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: betaKeys.all });
}

/** Approve one waitlist entry into a single-use invitation, sent when the deployment can send. */
export function approveWaitlistEntryMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: {
      id: string;
      email?: string;
    }): Promise<InviteOutcome> =>
      invitationOutcome(
        `/api/admin/lista-espera/${encodeURIComponent(input.id)}/approve`,
        {
          method: "POST",
          body: input.email ? { email: input.email } : {},
        },
        "That invitation could not be sent.",
      ),
    onSuccess: () => invalidateBeta(queryClient),
  });
}

/**
 * A new token for an address already on the guest list. Reissuing replaces the previous token, so
 * the link already sent stops working — which is why the screen asks first.
 */
export function resendBetaInviteMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: { email: string }): Promise<InviteOutcome> =>
      invitationOutcome(
        `/api/beta/invites/${encodeURIComponent(input.email)}/resend`,
        { method: "POST", body: {} },
        "That invitation could not be sent.",
      ),
    onSuccess: () => invalidateBeta(queryClient),
  });
}

export type RemoveInviteResult = {
  removed: boolean;
  invites: BetaInvite[];
};

/** Take one address off the guest list. An account already created from it stays. */
export function removeBetaInviteMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      email: string;
    }): Promise<RemoveInviteResult> => {
      const response = await tryClient(
        `/api/admin/beta-invites/${encodeURIComponent(input.email)}`,
        { method: "DELETE" },
      );
      const body = (await response.json().catch(() => undefined)) as
        | RemoveInviteResult
        | undefined;
      if (!response.ok || !body)
        throw new Error(i18n.t("Couldn't remove the invitation."));
      return body;
    },
    onSuccess: () => invalidateBeta(queryClient),
  });
}
