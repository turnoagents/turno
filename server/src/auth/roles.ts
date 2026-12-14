import { and, eq, ne } from "drizzle-orm";
import type { Database } from "../db/client";
import { userRoles, users } from "../db/schema";

export type OpenBotRole = "admin" | "user";

/**
 * Whether this address is an administrator by configuration.
 *
 * A floor, not the whole answer. Somebody named here is always an administrator and cannot be
 * demoted from the admin screen, which is what makes it the way back in when the last administrator
 * demotes themselves by accident. Everybody else's role is whatever an administrator has set.
 */
export function isConfiguredAdmin(
  email: string,
  initialAdminEmails: readonly string[],
): boolean {
  const normalizedEmail = email.trim().toLowerCase();

  return initialAdminEmails.some(
    (adminEmail) => adminEmail.trim().toLowerCase() === normalizedEmail,
  );
}

export function roleForEmail(
  email: string,
  initialAdminEmails: readonly string[],
): OpenBotRole {
  return isConfiguredAdmin(email, initialAdminEmails) ? "admin" : "user";
}

/**
 * Give somebody exactly one role.
 *
 * `user_roles` is a set with a `(user_id, role)` primary key and the guard takes `admin` if any row
 * says so, so setting a role means removing the rows that should not be there rather than only
 * inserting one. Both statements inside one transaction: between them a request arriving on another
 * process would find no role at all and be refused with a 403 that reads as a permissions bug.
 */
export async function setRole(
  database: Database,
  userId: string,
  role: OpenBotRole,
): Promise<OpenBotRole> {
  await database.transaction(async (tx) => {
    await tx
      .delete(userRoles)
      .where(and(eq(userRoles.userId, userId), ne(userRoles.role, role)));
    await tx.insert(userRoles).values({ userId, role }).onConflictDoNothing();
  });

  return role;
}

/**
 * The role a brand-new account starts with.
 *
 * The only moment configuration decides somebody who is not on the list: from here on that person's
 * role belongs to whoever administers the deployment.
 */
export async function seedRole(
  database: Database,
  userId: string,
  email: string,
  initialAdminEmails: readonly string[],
): Promise<OpenBotRole> {
  return setRole(database, userId, roleForEmail(email, initialAdminEmails));
}

/**
 * Re-apply the configured floor, on every sign-in.
 *
 * Only ever promotes, and only for an address the deployment names. Somebody added to the list
 * after they first signed in becomes an administrator at their next sign-in, which is the trap this
 * exists to close: the role used to be written once at account creation, so editing the list did
 * nothing at all and no screen could fix it.
 *
 * Everybody else is left exactly as they are, because their role is the admin screen's to decide and
 * a sign-in that overwrote it would make that screen lie the moment they came back.
 *
 * Answers whether this call is what granted the role, so the caller can put that on the audit trail.
 * Anybody who can edit the configuration can make themselves an administrator, and until this
 * returned something there was no row anywhere saying it had happened.
 */
export async function applyConfiguredAdmin(
  database: Database,
  userId: string,
  initialAdminEmails: readonly string[],
): Promise<boolean> {
  // Nothing configured cannot promote anybody, so there is no reason to read the user back.
  if (initialAdminEmails.length === 0) return false;

  const [user] = await database
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  // No user means a session is being made for somebody who is not there, which is not this module's
  // to report: Better Auth is about to fail on its own and would only be given a worse message here.
  if (!user) return false;

  if (!isConfiguredAdmin(user.email, initialAdminEmails)) return false;

  const [already] = await database
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(and(eq(userRoles.userId, userId), eq(userRoles.role, "admin")))
    .limit(1);

  await setRole(database, userId, "admin");

  // Whether this sign-in is what granted it. The caller writes an audit row when it did, and a
  // returning administrator must not produce one on every sign-in.
  return !already;
}

/**
 * Whether this deployment may give anybody a role at all (#448).
 *
 * The one gate every writer goes through. With `ACCOUNTS_IDENTITY_ONLY` on, an account here proves
 * who somebody is and nothing more: it is not a member of the workspace, so it gets no role and the
 * request guard refuses it everywhere but its own `/api/me`. The configured administrators are the
 * exception, for the reason they are the exception at the door: a deployment nobody can administer
 * is a deployment nobody can fix from inside.
 *
 * THIS IS ENFORCED WHERE THE ROLE IS WRITTEN, not where it is shown. The screen is one caller and a
 * second one appears with every new feature; `setRole` and the two invitation paths are the seams
 * all of them share. A refusal here is the only one a future caller cannot forget.
 */
export function mayGrantRole(input: {
  email: string;
  identityOnly: boolean;
  initialAdminEmails: readonly string[];
}): boolean {
  if (!input.identityOnly) return true;
  return isConfiguredAdmin(input.email, input.initialAdminEmails);
}

/** Why a role was not granted, in the words the routes and invitations return. */
export const IDENTITY_ONLY_ROLE_REFUSAL =
  "This account is only a sign-in: accounts created here are not given a role in this workspace. Administrators are named in INITIAL_ADMIN_EMAILS.";

/**
 * A refusal a route can answer, rather than a 500.
 *
 * `mayGrantRole` says no, and the caller is a request with somebody waiting on it: "this deployment
 * does not give roles" is a 409 — the state of the deployment is why the request cannot be carried
 * out — not an internal error. The type carries `status` so the route does not have to know which
 * writer refused.
 */
export class RoleRefusedError extends Error {
  readonly status = 409 as const;
  readonly code = "identity_only" as const;
  constructor(message = IDENTITY_ONLY_ROLE_REFUSAL) {
    super(message);
    this.name = "RoleRefusedError";
  }
}

/**
 * `seedRole` for an account that may not be given one.
 *
 * Answers whether a role was written. An identity-only deployment writes nothing for anybody but a
 * configured administrator, and says so by returning false rather than by throwing: this runs inside
 * the sign-in hooks, and a throw there would turn a guest's successful sign-in into a failed one.
 */
export async function seedRoleIfAllowed(
  database: Database,
  userId: string,
  email: string,
  initialAdminEmails: readonly string[],
  identityOnly: boolean,
): Promise<boolean> {
  if (!mayGrantRole({ email, identityOnly, initialAdminEmails })) return false;
  await seedRole(database, userId, email, initialAdminEmails);
  return true;
}
