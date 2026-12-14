import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { AuditEventType, AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import {
  IDENTITY_ONLY_ROLE_REFUSAL,
  mayGrantRole,
  type OpenBotRole,
} from "../auth/roles";
import type { Database } from "../db/client";
import { accounts, peopleInvitations, userRoles, users } from "../db/schema";
import type { EmailService, EmailTemplate } from "../email";
import { EmailRateLimitedError } from "../email";

const INVITATION_DAYS = 7;
const MIN_PASSWORD = 8;

export class InvitationError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429 | 503,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "InvitationError";
  }
}

export type Invitation = {
  id: string;
  email: string;
  role: OpenBotRole;
  expiresAt: string;
  acceptUrl: string;
  emailSent: boolean;
  emailTransport: "resend" | "log";
};

export type OpenInvitationSummary = {
  id: string;
  email: string;
  role: OpenBotRole;
  createdAt: string;
  expiresAt: string;
  invitedByName: string | null;
  invitedByEmail: string | null;
};

export type InvitationActor = {
  id: string;
  name?: string | null;
  email: string;
  role: "admin" | "user";
};

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 320
    ? email
    : null;
}

function readRole(value: unknown): OpenBotRole | null {
  return value === "admin" || value === "user" ? value : null;
}

export type PeopleInvitations = ReturnType<typeof createPeopleInvitations>;

export function createPeopleInvitations(deps: {
  database: Database;
  email: EmailService;
  appUrl: string;
  passwordAuth: boolean;
  hashPassword: (password: string) => Promise<string>;
  /** A Better Auth verification URL for an address, already signed for this deployment. */
  verificationUrl: (email: string) => Promise<string>;
  auditStore?: AuditStore;
  isRevoked?: (email: string) => Promise<boolean>;
  /**
   * Called after the invitation transaction commits. The shared-computer gate re-counts the
   * active people so a person accepted after boot blocks the computer immediately (#772 r2).
   */
  onPersonActivated?: () => unknown;
  /**
   * Whether an account here is an identity and not a member of the workspace (#448). An invitation
   * carries a role, so with this on no guest invitation can be issued: an administrator can only
   * invite somebody the configuration already names. Refused here, where the invitation is written,
   * rather than on the screen that asks for one.
   */
  identityOnly?: boolean;
  initialAdminEmails?: readonly string[];
}) {
  const { database, email } = deps;

  /** Refuse to give this address a role when this deployment does not give roles. */
  const refuseRole = (address: string) => {
    if (
      mayGrantRole({
        email: address,
        identityOnly: deps.identityOnly === true,
        initialAdminEmails: deps.initialAdminEmails ?? [],
      })
    )
      return;
    throw new InvitationError(409, "identity_only", IDENTITY_ONLY_ROLE_REFUSAL);
  };

  const record = async (
    actor: InvitationActor | null,
    eventType: AuditEventType,
    payload: Record<string, unknown>,
  ) => {
    if (!deps.auditStore) return;
    try {
      await recordAuditEvent(deps.auditStore, {
        eventType,
        targetType: "person",
        actorUserId: actor?.id,
        payload,
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "people-invitation-audit-write-failed",
          eventType,
          error: String(error),
        }),
      );
    }
  };

  const linkFor = async (email: string, token: string) =>
    deps.passwordAuth
      ? `${deps.appUrl}/accept-invitation?token=${encodeURIComponent(token)}`
      : deps.verificationUrl(email);

  const send = async (
    template: EmailTemplate,
    input: {
      to: string;
      name?: string | null;
      url: string;
      invitedBy?: string | null;
    },
  ): Promise<boolean> => {
    try {
      await email.sendTemplate(template, input);
      return true;
    } catch (error) {
      if (error instanceof EmailRateLimitedError)
        throw new InvitationError(
          429,
          "email_rate_limited",
          "Too many emails for this address. Try again later.",
          error.retryAfterSeconds,
        );
      console.error(
        JSON.stringify({
          type: "people-invitation-email-failed",
          template,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      return false;
    }
  };

  const openInvitation = async (email: string) => {
    const [row] = await database
      .select({
        id: peopleInvitations.id,
        email: peopleInvitations.email,
        role: peopleInvitations.role,
        expiresAt: peopleInvitations.expiresAt,
      })
      .from(peopleInvitations)
      .where(
        and(
          sql`lower(${peopleInvitations.email}) = ${email}`,
          isNull(peopleInvitations.acceptedAt),
        ),
      )
      .limit(1);
    return row;
  };

  const invitationDto = (
    row: {
      id: string;
      email: string;
      role: OpenBotRole;
      expiresAt: Date;
    },
    acceptUrl: string,
    emailSent: boolean,
  ): Invitation => ({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expiresAt.toISOString(),
    acceptUrl,
    emailSent,
    emailTransport: email.transport,
  });

  const issue = async (
    actor: InvitationActor,
    address: string,
    role: OpenBotRole,
  ): Promise<Invitation> => {
    // Every invitation carries a role, so every invitation passes here (#448). The two routes that
    // also write a `user_roles` row call `refuseRole` themselves, before the row exists.
    refuseRole(address);
    const id = `invite_${randomUUID()}`;
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(
      Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000,
    );
    await database.insert(peopleInvitations).values({
      id,
      email: address,
      role,
      tokenHash: hashToken(token),
      expiresAt,
      createdByUserId: actor.id,
    });
    const acceptUrl = await linkFor(address, token);
    const sent = await send(deps.passwordAuth ? "invitation" : "verify-email", {
      to: address,
      ...(actor.name ? { invitedBy: actor.name } : {}),
      url: acceptUrl,
    });
    await record(actor, "person.invited", { email: address, role });
    return invitationDto(
      { id, email: address, role, expiresAt },
      acceptUrl,
      email.configured && sent,
    );
  };

  return {
    async invite(
      actor: InvitationActor,
      input: { email?: unknown; role?: unknown },
    ): Promise<Invitation> {
      const address = normalizeEmail(input.email);
      if (!address)
        throw new InvitationError(400, "invalid_email", "Enter a valid email.");
      const role = readRole(input.role);
      if (!role)
        throw new InvitationError(400, "invalid_role", "Choose a valid role.");
      refuseRole(address);

      const [existing] = await database
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${address}`)
        .limit(1);
      if (existing)
        throw new InvitationError(
          409,
          "person_exists",
          "That email already has an account.",
        );
      if (await deps.isRevoked?.(address))
        throw new InvitationError(
          409,
          "person_revoked",
          "That email was removed from this deployment.",
        );
      if (await openInvitation(address))
        throw new InvitationError(
          409,
          "invitation_open",
          "That email already has an open invitation.",
        );

      /*
       * An SSO verification token names a user to mark verified. The invitation is therefore also
       * the moment the row is made, exactly as `createPerson` does; nothing about it is a way in
       * until the provider attaches an account.
       */
      if (!deps.passwordAuth) {
        const userId = randomUUID();
        await database.transaction(async (transaction) => {
          await transaction.insert(users).values({
            id: userId,
            email: address,
            name: address.split("@")[0] ?? address,
            emailVerified: false,
          });
          await transaction
            .insert(userRoles)
            .values({ userId, role })
            .onConflictDoNothing();
        });
        await record(actor, "person.created", { email: address, role });
      }

      return issue(actor, address, role);
    },

    /**
     * Make the person row an administrator asked for, before they have signed in.
     *
     * The contract's create route is for a deployment whose people arrive through an identity
     * provider; with password auth the same act also creates an invitation, because a row with no
     * password is not a way in. The response is the person; the invitation is a side effect the
     * dialog does not need to show, and the email carries the link.
     */
    async createPerson(
      actor: InvitationActor,
      input: { name?: unknown; email?: unknown; role?: unknown },
    ): Promise<{ id: string; invitation?: Invitation }> {
      const address = normalizeEmail(input.email);
      if (!address)
        throw new InvitationError(400, "invalid_email", "Enter a valid email.");
      const role = readRole(input.role);
      if (!role)
        throw new InvitationError(400, "invalid_role", "Choose a valid role.");
      const name =
        typeof input.name === "string" && input.name.trim().length > 0
          ? input.name.trim().slice(0, 120)
          : null;
      if (!name)
        throw new InvitationError(400, "invalid_name", "Enter a name.");
      // Before the user row and its role row: a refusal must leave neither behind.
      refuseRole(address);

      const [existing] = await database
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${address}`)
        .limit(1);
      if (existing)
        throw new InvitationError(
          409,
          "person_exists",
          "That email already has an account.",
        );
      if (await deps.isRevoked?.(address))
        throw new InvitationError(
          409,
          "person_revoked",
          "That email was removed from this deployment.",
        );

      const userId = randomUUID();
      await database.transaction(async (transaction) => {
        await transaction.insert(users).values({
          id: userId,
          email: address,
          name,
          emailVerified: false,
        });
        await transaction
          .insert(userRoles)
          .values({ userId, role })
          .onConflictDoNothing();
      });
      await record(actor, "person.created", { email: address, role });
      if (deps.passwordAuth)
        return { id: userId, invitation: await issue(actor, address, role) };
      // With SSO the way in is the provider; this message only proves the address belongs to the
      // person the administrator named, and takes them to the sign-in screen.
      await send("verify-email", {
        to: address,
        name,
        url: await deps.verificationUrl(address),
      });
      return { id: userId };
    },

    async resend(actor: InvitationActor, id: string): Promise<Invitation> {
      const [row] = await database
        .select({
          id: peopleInvitations.id,
          email: peopleInvitations.email,
          role: peopleInvitations.role,
          expiresAt: peopleInvitations.expiresAt,
        })
        .from(peopleInvitations)
        .where(
          and(
            eq(peopleInvitations.id, id),
            isNull(peopleInvitations.acceptedAt),
          ),
        )
        .limit(1);
      if (!row)
        throw new InvitationError(
          404,
          "invitation_not_found",
          "That invitation is no longer open.",
        );

      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(
        Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000,
      );
      await database
        .update(peopleInvitations)
        .set({
          tokenHash: hashToken(token),
          expiresAt,
          lastSentAt: new Date(),
        })
        .where(eq(peopleInvitations.id, id));
      const acceptUrl = await linkFor(row.email, token);
      const sent = await send(
        deps.passwordAuth ? "invitation" : "verify-email",
        {
          to: row.email,
          ...(actor.name ? { invitedBy: actor.name } : {}),
          url: acceptUrl,
        },
      );
      await record(actor, "person.invited", {
        email: row.email,
        role: row.role,
        resent: true,
      });
      return invitationDto(
        { ...row, expiresAt },
        acceptUrl,
        email.configured && sent,
      );
    },

    /**
     * What a link knows before anybody types anything.
     *
     * `/accept-invitation?token=…` drew the whole form for a token that was already spent or made
     * up, and only said so after the person chose a password and pressed the button (#377, D18).
     * The screen asks this on load and says the link is gone before asking for anything.
     */
    async listOpen(): Promise<OpenInvitationSummary[]> {
      const rows = await database
        .select({
          id: peopleInvitations.id,
          email: peopleInvitations.email,
          role: peopleInvitations.role,
          createdAt: peopleInvitations.createdAt,
          expiresAt: peopleInvitations.expiresAt,
          invitedByName: users.name,
          invitedByEmail: users.email,
        })
        .from(peopleInvitations)
        .leftJoin(users, eq(peopleInvitations.createdByUserId, users.id))
        .where(
          and(
            isNull(peopleInvitations.acceptedAt),
            gt(peopleInvitations.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(peopleInvitations.createdAt));
      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        invitedByName: row.invitedByName ?? null,
        invitedByEmail: row.invitedByEmail ?? null,
      }));
    },

    async cancel(
      actor: InvitationActor,
      id: string,
    ): Promise<{
      id: string;
      email: string;
      role: OpenBotRole;
      cancelled: true;
    }> {
      const [removed] = await database
        .delete(peopleInvitations)
        .where(
          and(
            eq(peopleInvitations.id, id),
            isNull(peopleInvitations.acceptedAt),
          ),
        )
        .returning({
          id: peopleInvitations.id,
          email: peopleInvitations.email,
          role: peopleInvitations.role,
        });
      if (!removed)
        throw new InvitationError(
          404,
          "invitation_not_found",
          "That invitation is no longer open.",
        );
      await record(actor, "person.invitation_cancelled", {
        invitationId: removed.id,
        email: removed.email,
        role: removed.role,
      });
      return {
        id: removed.id,
        email: removed.email,
        role: removed.role,
        cancelled: true,
      };
    },

    async peek(token?: unknown): Promise<{ email: string } | null> {
      if (typeof token !== "string" || token.length === 0) return null;
      const [row] = await database
        .select({ email: peopleInvitations.email })
        .from(peopleInvitations)
        .where(
          and(
            eq(peopleInvitations.tokenHash, hashToken(token)),
            isNull(peopleInvitations.acceptedAt),
            gt(peopleInvitations.expiresAt, new Date()),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    /**
     * Accept a one-time invitation.
     *
     * The token is consumed in the same transaction that makes the person, so a double click cannot
     * create two accounts and an expired link cannot be replayed. With password auth the account is
     * created here, verified by the click that carried the token; with SSO no password is asked for,
     * and the row is ready for the provider to attach on first sign-in.
     */
    async accept(input: {
      token?: unknown;
      name?: unknown;
      password?: unknown;
    }): Promise<{ email: string; passwordAuth: boolean }> {
      if (typeof input.token !== "string" || input.token.length === 0)
        throw new InvitationError(
          400,
          "invalid_invitation",
          "This invitation link is not valid.",
        );
      const name =
        typeof input.name === "string" && input.name.trim().length > 0
          ? input.name.trim().slice(0, 120)
          : null;
      const password =
        typeof input.password === "string" ? input.password : null;
      if (deps.passwordAuth && (!password || password.length < MIN_PASSWORD))
        throw new InvitationError(
          400,
          "password_too_short",
          `Use at least ${MIN_PASSWORD} characters.`,
        );

      const hash = hashToken(input.token);
      // Hash outside the DB transaction so we never hold a FOR UPDATE row lock across slow
      // password hashing, and any concurrent cancel commits cleanly before the lock is taken (#17).
      const hashedPassword =
        deps.passwordAuth && password
          ? await deps.hashPassword(password)
          : null;
      const result = await database.transaction(
        async (transaction) => {
          const [invitation] = await transaction
            .select({
              id: peopleInvitations.id,
              email: peopleInvitations.email,
              role: peopleInvitations.role,
              expiresAt: peopleInvitations.expiresAt,
            })
            .from(peopleInvitations)
            .where(
              and(
                eq(peopleInvitations.tokenHash, hash),
                isNull(peopleInvitations.acceptedAt),
              ),
            )
            .for("update")
            .limit(1);
          if (!invitation || invitation.expiresAt.getTime() <= Date.now())
            throw new InvitationError(
              400,
              "invalid_invitation",
              "This invitation link is not valid or has expired.",
            );
          /*
           * An invitation issued before this deployment became identity-only (#448) would still
           * carry a role. Refused at the moment it is accepted, inside the transaction: a link in
           * somebody's inbox is not a reason to give a guest a role after the decision changed.
           */
          refuseRole(invitation.email);

          const [consumed] = await transaction
            .update(peopleInvitations)
            .set({ acceptedAt: new Date() })
            .where(
              and(
                eq(peopleInvitations.id, invitation.id),
                isNull(peopleInvitations.acceptedAt),
              ),
            )
            .returning({ id: peopleInvitations.id });
          if (!consumed)
            throw new InvitationError(
              400,
              "invalid_invitation",
              "This invitation link is not valid or has expired.",
            );

          const [found] = await transaction
            .select({ id: users.id })
            .from(users)
            .where(sql`lower(${users.email}) = ${invitation.email}`)
            .limit(1);
          let userId = found?.id;
          if (!userId) {
            userId = randomUUID();
            await transaction.insert(users).values({
              id: userId,
              email: invitation.email,
              name: name ?? invitation.email.split("@")[0] ?? invitation.email,
              // The click that carried the token is proof enough of the address.
              emailVerified: true,
            });
          } else {
            await transaction
              .update(users)
              .set({ emailVerified: true, updatedAt: new Date() })
              .where(eq(users.id, userId));
          }

          if (hashedPassword) {
            await transaction
              .insert(accounts)
              .values({
                id: randomUUID(),
                accountId: userId,
                providerId: "credential",
                issuer: "local:credential",
                userId,
                password: hashedPassword,
              })
              .onConflictDoUpdate({
                target: [accounts.providerId, accounts.accountId],
                set: { password: hashedPassword, updatedAt: new Date() },
              });
          }

          await transaction
            .delete(userRoles)
            .where(
              and(
                eq(userRoles.userId, userId),
                ne(userRoles.role, invitation.role),
              ),
            );
          await transaction
            .insert(userRoles)
            .values({ userId, role: invitation.role })
            .onConflictDoNothing();
          await record(null, "person.accepted", {
            email: invitation.email,
            role: invitation.role,
          });
          return {
            email: invitation.email,
            passwordAuth: deps.passwordAuth,
          };
        },
        { isolationLevel: "read committed" },
      );
      await deps.onPersonActivated?.();
      return result;
    },
  };
}
