import { APIError } from "better-auth/api";
import { isConfiguredAdmin } from "./roles";

/** The audit reason a refused new account writes, the same event the other sign-in filters use. */
export const BETA_INVITE_REFUSAL_REASON = "not invited";

export type BetaInviteLocale = "pt-BR" | "en";

export function betaInviteLocale(
  acceptLanguage: string | null | undefined,
): BetaInviteLocale {
  const value = String(acceptLanguage ?? "").toLowerCase();
  const pt = value.indexOf("pt");
  const en = value.indexOf("en");
  return pt >= 0 && (en < 0 || pt < en) ? "pt-BR" : "en";
}

/**
 * What a person sees when the beta is closed and their address is not on the list.
 *
 * Both languages are here because the server has no i18n; the locale comes from the sign-in
 * request's `Accept-Language`, and English is the fallback. The link is optional so a deployment
 * without a request form still refuses clearly.
 */
export function betaInviteRefusalMessage(
  locale: BetaInviteLocale,
  requestUrl?: string,
): string {
  if (locale === "pt-BR") {
    return requestUrl
      ? `O Turno está em beta fechada. Peça acesso em ${requestUrl}`
      : "O Turno está em beta fechada. Peça acesso ao administrador.";
  }
  return requestUrl
    ? `Turno is in a closed beta. Request access at ${requestUrl}`
    : "Turno is in a closed beta. Ask an administrator for access.";
}

/**
 * The gate at the one seam every provider shares: Better Auth creates a user row.
 *
 * A person already in the users table never reaches here, so closing the beta does not sign out
 * the people already using it. An address in INITIAL_ADMIN_EMAILS is always admitted, because the
 * administrator floor has to be able to get in even if somebody forgets to invite it. The check is
 * provider-agnostic by construction: Google, Microsoft, Okta, SCIM and a password seed all create
 * users through this hook.
 */
export async function enforceBetaInvite(input: {
  email: string;
  inviteOnly: boolean;
  initialAdminEmails: readonly string[];
  isInvited?: (email: string) => Promise<boolean>;
  requestUrl?: string;
  acceptLanguage?: string | null;
  recordRefusal: (reason: string) => Promise<void>;
}): Promise<void> {
  if (!input.inviteOnly) return;
  if (isConfiguredAdmin(input.email, input.initialAdminEmails)) return;
  if (await input.isInvited?.(input.email)) return;
  await input.recordRefusal(BETA_INVITE_REFUSAL_REASON);
  throw new APIError("FORBIDDEN", {
    message: betaInviteRefusalMessage(
      betaInviteLocale(input.acceptLanguage),
      input.requestUrl,
    ),
  });
}
