import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import type { EmailService } from "../email";
import type { WaitlistStore } from "../waitlist/store";
import {
  type BetaInviteStore,
  isBetaInviteEmail,
  MAX_BETA_INVITES_PER_REQUEST,
} from "./invites";
import {
  recordBetaInviteInvitation,
  sendBetaInvite,
} from "./waitlist-approval";

/**
 * The beta guest list, for the Admin screen.
 *
 * Administrator-only, because adding an address is the same power as creating an account while the
 * beta is closed. Listing stays available after the beta opens so the list can be reviewed and
 * cleaned; the gate itself only reads it when `SIGNUP_INVITE_ONLY` is on.
 */
export function createBetaInviteRoutes(
  deps: { store: BetaInviteStore },
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    return context.json({ invites: await deps.store.list() });
  });

  routes.post("/", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const body = (await context.req.json().catch(() => null)) as {
      emails?: unknown;
      email?: unknown;
      note?: unknown;
    } | null;
    const raw = body?.emails ?? body?.email;
    const emails = (
      Array.isArray(raw)
        ? raw
        : typeof raw === "string"
          ? raw.split(/[\s,;]+/)
          : []
    )
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
    if (emails.length === 0)
      return context.json(
        {
          error: "emails_required",
          message:
            "Give at least one email address. / Informe ao menos um endereço de e-mail.",
        },
        400,
      );
    if (emails.length > MAX_BETA_INVITES_PER_REQUEST)
      return context.json(
        {
          error: "too_many_emails",
          message: `Add at most ${MAX_BETA_INVITES_PER_REQUEST} addresses at a time. / Adicione no máximo ${MAX_BETA_INVITES_PER_REQUEST} endereços por vez.`,
        },
        400,
      );
    const malformed = emails.filter((email) => !isBetaInviteEmail(email));
    if (malformed.length === emails.length)
      return context.json(
        {
          error: "invalid_emails",
          message:
            "No valid email address was given. / Nenhum endereço de e-mail válido foi informado.",
          invalid: malformed,
        },
        400,
      );
    const note = typeof body?.note === "string" ? body.note : undefined;
    const result = await deps.store.addMany(
      context.var.actor.email || context.var.actor.id,
      emails,
      note,
    );
    return context.json(
      {
        ...result,
        invites: await deps.store.list(),
      },
      result.added.length > 0 ? 201 : 200,
    );
  });

  routes.delete("/:email", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    let email: string;
    try {
      email = decodeURIComponent(context.req.param("email"));
    } catch {
      return context.json(
        {
          error: "invalid_email",
          message:
            "That email address is not readable. / Esse endereço de e-mail não pôde ser lido.",
        },
        400,
      );
    }
    if (!isBetaInviteEmail(email))
      return context.json(
        {
          error: "invalid_email",
          message:
            "That is not a valid email address. / Esse não é um endereço de e-mail válido.",
        },
        400,
      );
    return context.json({
      removed: await deps.store.remove(email),
      invites: await deps.store.list(),
    });
  });

  return routes;
}

/**
 * The admin's resend, at the path the waitlist screen uses.
 *
 * A resend is an approval repeated for an address already on the guest list: it replaces the token,
 * so the previous link stops working, and sends the invitation again. The waitlist row supplies the
 * name and language; its note supplies the waitlist voice. Manual invites keep the ordinary voice.
 */
export function createBetaInviteResendRoutes(
  deps: {
    store: BetaInviteStore;
    waitlist?: Pick<WaitlistStore, "findByEmail">;
    email: EmailService;
    appUrl: string;
    auditStore?: AuditStore;
  },
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/:email/resend", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;

    let email: string;
    try {
      email = decodeURIComponent(context.req.param("email"));
    } catch {
      email = "";
    }
    const invite = await deps.store.find(email);
    if (!invite)
      return context.json(
        {
          error: "invite_not_found",
          message:
            "That email is not on the beta guest list. / Esse e-mail não está na lista de convidados da beta.",
        },
        404,
      );

    // The approval writes this note; it is what distinguishes a waitlist invitation from one an
    // administrator added by hand. The row supplies the language and the name when it still exists.
    const waitlist = await deps.waitlist?.findByEmail(invite.email);
    const fromWaitlist = invite.note?.startsWith("lista de espera:") === true;
    const locale =
      waitlist?.locale === "en"
        ? "en"
        : waitlist?.locale === "pt-BR"
          ? "pt-BR"
          : null;
    const result = await sendBetaInvite(
      { invites: deps.store, email: deps.email, appUrl: deps.appUrl },
      {
        email: invite.email,
        name: waitlist?.name ?? null,
        ...(invite.note ? { note: invite.note } : {}),
        invitedBy: context.var.actor.email || context.var.actor.id,
        ...(locale ? { locale } : {}),
        waitlist: fromWaitlist,
      },
    );
    await recordBetaInviteInvitation(
      deps.auditStore,
      context.var.actor,
      result.invite.email,
      true,
    );
    return context.json(result);
  });

  return routes;
}
