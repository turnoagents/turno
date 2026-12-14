import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * The beta waitlist and guest list, as the Admin screen reads them.
 *
 * Both routes are administrator-only on the server. The waitlist holds what the public forms sent:
 * the site's beta form carries an address and an asked language, the older company forms carry a
 * company and a contact instead. A guest row is one address on the beta list and, when an invitation
 * was sent, the single-use token's state — never the token itself.
 */
export type WaitlistEntry = {
  id: string;
  origin: string;
  email: string | null;
  company: string | null;
  name: string | null;
  contact: string | null;
  size: string | null;
  routine: string | null;
  whereRuns: string | null;
  /** `pt-BR`, `en`, or null when the form did not ask. */
  locale: string | null;
  /**
   * The optional second step (#615): the slug the person chose, or null when they did not answer.
   * The screen translates the slug; the server never stores a sentence.
   */
  profile: string | null;
  area: string | null;
  objectives: string[] | null;
  aiTools: string[] | null;
  channel: string | null;
  note: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  /** The post that brought the person, `li-01-manifesto` (#615). */
  utmContent: string | null;
  /** When the second step was answered; null for an entry that only signed up. */
  completedAt: string | null;
  createdAt: string;
};

export type BetaInvite = {
  email: string;
  invitedBy: string;
  note: string | null;
  /** Null for an address added by hand, which has no link of its own. */
  tokenExpiresAt: string | null;
  usedAt: string | null;
  createdAt: string;
};

/** What the server says about the one email it tried to send, and the link when it could not. */
export type InviteDelivery = {
  configured: boolean;
  sent: boolean;
  /** Present when there is no sender or the send failed, so an admin can copy it. */
  link?: string;
  error?: "email_failed";
};

export type InviteOutcome = {
  invite: { email: string; expiresAt: string };
  delivery: InviteDelivery;
};

export type BetaInviteStatus = "pending" | "used" | "expired";

/**
 * The state of one invitation, derived from the row rather than stored.
 *
 * `used` wins over the clock: an address that created an account stays used after its token would
 * have expired. An address added by hand has no token at all, and is still pending — the beta gate
 * reads the address, not the link.
 */
export function betaInviteStatus(
  invite: Pick<BetaInvite, "tokenExpiresAt" | "usedAt">,
  now = Date.now(),
): BetaInviteStatus {
  if (invite.usedAt) return "used";
  if (invite.tokenExpiresAt && new Date(invite.tokenExpiresAt).getTime() <= now)
    return "expired";
  return "pending";
}

export const betaKeys = {
  all: ["beta"] as const,
  waitlist: (filters: WaitlistFilters = {}) =>
    [
      "beta",
      "waitlist",
      filters.profile ?? "",
      filters.area ?? "",
      filters.channel ?? "",
      filters.utmContent ?? "",
    ] as const,
  invites: ["beta", "invites"] as const,
};

/** The admin list's filters (#615). A null or absent value means every row. */
export type WaitlistFilters = {
  profile?: string | null;
  area?: string | null;
  channel?: string | null;
  /** Part of a `utm_content`, matched by the server; the post that brought the person. */
  utmContent?: string | null;
};

export function waitlistQueryOptions(filters: WaitlistFilters = {}) {
  const query = new URLSearchParams();
  if (filters.profile) query.set("perfil", filters.profile);
  if (filters.area) query.set("area", filters.area);
  if (filters.channel) query.set("canal", filters.channel);
  if (filters.utmContent) query.set("utm_content", filters.utmContent);
  const suffix = query.toString() ? `?${query}` : "";
  return queryOptions({
    queryKey: betaKeys.waitlist(filters),
    queryFn: async (): Promise<WaitlistEntry[]> => {
      const response = await client(`/api/admin/lista-espera${suffix}`, {
        fallback: "Couldn't load the waitlist.",
      });
      const body = (await response.json()) as { entries: WaitlistEntry[] };
      return body.entries;
    },
  });
}

export function betaInvitesQueryOptions() {
  return queryOptions({
    queryKey: betaKeys.invites,
    queryFn: async (): Promise<BetaInvite[]> => {
      const response = await client("/api/admin/beta-invites", {
        fallback: "Couldn't load the guest list.",
      });
      const body = (await response.json()) as { invites: BetaInvite[] };
      return body.invites;
    },
  });
}
