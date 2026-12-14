import type { AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import type { EmailLocale, EmailService } from "../email";
import {
  type BetaInviteStore,
  isBetaInviteEmail,
  normalizeBetaInviteEmail,
} from "./invites";

export class WaitlistApprovalError extends Error {
  constructor(
    readonly status: 400 | 404 | 503,
    message: string,
  ) {
    super(message);
    this.name = "WaitlistApprovalError";
  }
}

/** The response the approval and the resend share. */
export type BetaInviteDelivery = {
  invite: { email: string; expiresAt: Date };
  delivery: {
    configured: boolean;
    sent: boolean;
    /** Present when no sender is configured, or when sending failed, so an admin can copy it. */
    link?: string;
    error?: "email_failed";
  };
};

/** Kept as the approval's name; the shape is the same response the resend returns. */
export type WaitlistApproval = BetaInviteDelivery;

/**
 * The audit row both the approval and the resend write.
 *
 * The event is the one people invitations already use. The payload names the address and the
 * guest-list source; a resend also says so, because "invited" twice is a different fact from one
 * invitation. The token never enters the trail.
 */
export async function recordBetaInviteInvitation(
  auditStore: AuditStore | undefined,
  actor: { id: string },
  email: string,
  resent = false,
): Promise<void> {
  if (!auditStore) return;
  try {
    await recordAuditEvent(auditStore, {
      eventType: "person.invited",
      targetType: "person",
      actorUserId: actor.id,
      payload: {
        email,
        source: "beta_invite",
        ...(resent ? { resent: true } : {}),
      },
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "beta-invite-audit-write-failed",
        eventType: "person.invited",
        error: String(error),
      }),
    );
  }
}

/**
 * Creates the single-use token and sends the invitation through the deployment's one mail
 * transport. The token is returned once and never stored: only its hash goes to beta_invites.
 *
 * Shared by the waitlist approval and the admin resend so the two cannot disagree about the link,
 * the language, the waitlist voice, or what happens when the transport fails. The caller writes
 * the audit row, because only it knows whether this was an approval or a resend.
 */
export async function sendBetaInvite(
  deps: {
    invites: BetaInviteStore;
    email: EmailService;
    appUrl: string;
  },
  input: {
    email: string;
    name?: string | null;
    note?: string;
    invitedBy?: string | null;
    locale?: EmailLocale | null;
    waitlist?: boolean;
  },
): Promise<BetaInviteDelivery> {
  const created = await deps.invites.createTokenInvite({
    email: input.email,
    invitedBy: input.invitedBy || "Turno",
    note: input.note,
  });
  const link = `${deps.appUrl.replace(/\/+$/, "")}/sign?invite=${encodeURIComponent(created.token)}`;
  if (!deps.email.configured) {
    return {
      invite: { email: created.email, expiresAt: created.expiresAt },
      delivery: { configured: false, sent: false, link },
    };
  }
  try {
    await deps.email.sendTemplate("invitation", {
      to: created.email,
      name: input.name,
      url: link,
      invitedBy: input.invitedBy ?? null,
      ...(input.waitlist ? { waitlist: true } : {}),
      ...(input.locale ? { locale: input.locale } : {}),
    });
    return {
      invite: { email: created.email, expiresAt: created.expiresAt },
      delivery: { configured: true, sent: true },
    };
  } catch {
    // The token exists and is valid; the admin still gets the link rather than losing the
    // invitation to a transport failure. The error names no credential and no address.
    return {
      invite: { email: created.email, expiresAt: created.expiresAt },
      delivery: {
        configured: true,
        sent: false,
        link,
        error: "email_failed",
      },
    };
  }
}

/**
 * Approving one waitlist entry: the email address gets a single-use link, the link is sent through
 * the deployment's one mail transport, and the admin gets it back to copy whenever the machine did
 * not send it.
 */
export function createWaitlistApproval(deps: {
  invites: BetaInviteStore;
  email: EmailService;
  appUrl: string;
  auditStore?: AuditStore;
}) {
  return async (input: {
    actor: { email: string; id: string };
    entry: {
      email: string | null;
      name: string | null;
      origin: string;
      locale: string | null;
    };
    emailOverride?: unknown;
  }): Promise<WaitlistApproval> => {
    const chosen = normalizeBetaInviteEmail(
      input.entry.email || input.emailOverride,
    );
    if (!isBetaInviteEmail(chosen))
      throw new WaitlistApprovalError(
        400,
        "This waitlist entry has no email address. Give one to approve it. / Esta inscrição não tem e-mail. Informe um para aprovar.",
      );
    const result = await sendBetaInvite(deps, {
      email: chosen,
      name: input.entry.name,
      note: `lista de espera: ${input.entry.origin}`,
      invitedBy: input.actor.email || input.actor.id,
      // The site's beta form asked; every older origin leaves it null and keeps the bilingual
      // message. An unknown stored value is treated as Portuguese, the site's default.
      locale:
        input.entry.locale === "en"
          ? "en"
          : input.entry.locale === "pt-BR"
            ? "pt-BR"
            : null,
      waitlist: true,
    });
    await recordBetaInviteInvitation(
      deps.auditStore,
      input.actor,
      result.invite.email,
    );
    return result;
  };
}

/**
 * The second half of the invitation flow: the sign-up screen reads an invite before showing the
 * prefilled address, and the account creation burns the token.
 */
export function invitationRefusalMessage(
  reason: "invalid" | "email",
  locale: string | null | undefined,
): string {
  const pt = String(locale ?? "")
    .toLowerCase()
    .startsWith("pt");
  if (reason === "email")
    return pt
      ? "Este convite é para outro e-mail. Use o endereço que recebeu o convite."
      : "This invitation is for another email address. Use the address that received it.";
  return pt
    ? "Este convite venceu ou já foi usado. Peça um novo convite."
    : "This invitation has expired or was already used. Ask for a new invitation.";
}
