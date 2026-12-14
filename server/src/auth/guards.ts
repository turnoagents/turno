import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import type { Database } from "../db/client";
import { userRoles } from "../db/schema";
import type { OpenBotRole } from "./roles";

export type AuthenticatedActor = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  role: OpenBotRole;
};

/**
 * A signed-in account, with or without a workspace role (#302, brief 2).
 *
 * The phone connects to a computer with the same account that signs in on it, and on a cloud
 * deployment that account may have no role at all: the computer is the workspace. So the routes
 * that open the phone's signaling door accept any valid session, while the role stays optional and
 * every other route keeps refusing a role-less session exactly as before.
 */
export type AuthenticatedAccount = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  role?: OpenBotRole;
};

export type AuthService = {
  handler: (request: Request) => Response | Promise<Response>;
  api: {
    getSession: (input: {
      headers: Headers;
      query?: { disableCookieCache: boolean };
    }) => Promise<{
      user: {
        id: string;
        email: string;
        name?: string | null;
        image?: string | null;
        /** Set only by a server-verified organization authority. */
        role?: OpenBotRole;
      };
    } | null>;
  };
};

export type RoleRepository = {
  rolesForUser: (userId: string) => Promise<OpenBotRole[]>;
};

export type AppVariables = {
  actor: AuthenticatedActor;
  /**
   * The signed-in account of a `/api/connect` request (#302), role or no role.
   *
   * Set only by `createRequireAccount`, which is mounted only on the phone's signaling routes. When
   * the account has a role, `actor` is set as well, so the rest of those routes keeps the same shape.
   */
  account?: AuthenticatedAccount;
  /**
   * A signed-in person this deployment gives no workspace role (#448).
   *
   * Set only by the routes that accept a guest — `/api/me` and nothing else. A guest is not an
   * actor: they have no role, so every route behind `requireUser` still refuses them, and this
   * variable exists so the one route that names them does not have to pretend otherwise.
   */
  identity?: {
    id: string;
    email: string;
    name?: string | null;
    image?: string | null;
  };
  /**
   * The person an `oba_` access token belongs to, resolved by the authorization server's bearer
   * middleware. Present only on the routes the contract lets a token reach; those routes treat it
   * as the session, so a request carries either a cookie or a bearer and never has to care which.
   */
  oauthActor?: AuthenticatedActor;
  /** The scopes the app's access token carries, for a `/api/v2` handler to check its own. */
  oauthScopes?: string[];
  /** The organization the request is working in, from the address or `OpenBot-Organization`. */
  organizationId?: string;
  /**
   * The member whose desktop worker is calling `/api/host-access/desktop/*` (#551). Set only by the
   * route's `requireDesktop` after verifying a member token; absent for the installation's local
   * worker, which uses the shared desktop token.
   */
  desktopActor?: string;
  /** The desktop id inside that worker's token, for logs and a future per-desktop registry. */
  desktopId?: string;
  /**
   * The device a socket's token named, verified before the upgrade (#389).
   *
   * Set by the device socket's own middleware, which is the one route that authenticates with a
   * device token instead of a session; the upgrade handler reads it rather than asking again.
   */
  device?: {
    ok: true;
    device: { id: string };
    userId: string;
  };
};

export function createRoleRepository(database: Database): RoleRepository {
  return {
    rolesForUser: async (userId) => {
      const records = await database
        .select({ role: userRoles.role })
        .from(userRoles)
        .where(eq(userRoles.userId, userId));

      return records.map((record) => record.role);
    },
  };
}

export function createRequireUser(
  auth: AuthService,
  roleRepository: RoleRepository,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    // An app's access token has already been checked, against the route's scope, by the bearer
    // middleware in front of every API route. It is this request's sign-in; there is no cookie to
    // ask Better Auth about.
    if (context.var.oauthActor) {
      context.set("actor", context.var.oauthActor);
      await next();
      return;
    }
    const session = await auth.api.getSession({
      headers: context.req.raw.headers,
      query: { disableCookieCache: true },
    });

    if (!session) {
      return context.json({ error: "Authentication required." }, 401);
    }

    const roles = session.user.role
      ? [session.user.role]
      : await roleRepository.rolesForUser(session.user.id);
    const role = roles.includes("admin")
      ? "admin"
      : roles.includes("user")
        ? "user"
        : undefined;

    if (!role) {
      return context.json({ error: "Authorization required." }, 403);
    }

    context.set("actor", {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      image: session.user.image,
      role,
    });
    await next();
  };
}

export function requireAdmin(context: Context<{ Variables: AppVariables }>) {
  if (context.var.actor.role !== "admin") {
    return context.json({ error: "Only an admin can do this." }, 403);
  }

  return undefined;
}

/**
 * Signs somebody in for the one route that names them, role or no role (#448).
 *
 * Separate from `createRequireUser` on purpose. That one refuses an account with no role, which is
 * right for every workspace route and wrong for `/api/me`: a guest's whole account is being told
 * who they are, and refusing that would leave the app with a session it cannot even render. What it
 * sets is a generic `RequestHandler`-shaped contract — middleware that sets `identity` instead of
 * `actor` — and adding a role here would be the one thing that turns a guest into a member.
 */
export function createRequireIdentity(
  auth: AuthService,
  roleRepository: RoleRepository,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    /*
     * An app's bearer has already been decided by the authorization server: the identity verdict
     * answers this route itself and never reaches here, so an `oauthActor` means a token with a
     * workspace scope, which is an actor and not an identity.
     */
    if (context.var.oauthActor) {
      context.set("actor", context.var.oauthActor);
      await next();
      return;
    }
    const session = await auth.api.getSession({
      headers: context.req.raw.headers,
      query: { disableCookieCache: true },
    });
    if (!session) {
      return context.json({ error: "Authentication required." }, 401);
    }
    const roles = session.user.role
      ? [session.user.role]
      : await roleRepository.rolesForUser(session.user.id);
    const role = roles.includes("admin")
      ? "admin"
      : roles.includes("user")
        ? "user"
        : undefined;
    if (role) {
      context.set("actor", {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        image: session.user.image,
        role,
      });
      await next();
      return;
    }
    context.set("identity", {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      image: session.user.image,
    });
    await next();
  };
}

/**
 * A valid session, a role whether it has one or not — for the phone's signaling door only (#302).
 *
 * WHY IT EXISTS. On a cloud deployment the person's workspace is their own computer, and their
 * account is created by an invitation with no role (`ACCOUNTS_IDENTITY_ONLY`). The phone signs in
 * with that account and must be able to ask for a signaling token and read the account's
 * computers; `requireUser` answers both with a 403 and the feature cannot work. This guard is
 * mounted on `/api/connect/signaling-token` and `/api/connect/computers`, and on nothing else.
 *
 * WHAT IT DOES NOT DO. It never invents a role: a role-less account gets `account` and no `actor`,
 * so a handler that needs workspace powers still fails to find one. Every other route keeps
 * `requireUser`, and `/api/me` keeps its own `requireIdentity` (#448).
 */
export function createRequireAccount(
  auth: AuthService,
  roleRepository: RoleRepository,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    // An app's bearer was already decided, and it carries a workspace scope: it is an actor.
    if (context.var.oauthActor) {
      context.set("actor", context.var.oauthActor);
      context.set("account", {
        id: context.var.oauthActor.id,
        email: context.var.oauthActor.email,
        name: context.var.oauthActor.name,
        image: context.var.oauthActor.image,
        role: context.var.oauthActor.role,
      });
      await next();
      return;
    }
    const session = await auth.api.getSession({
      headers: context.req.raw.headers,
      query: { disableCookieCache: true },
    });
    if (!session) {
      return context.json({ error: "Authentication required." }, 401);
    }
    const roles = session.user.role
      ? [session.user.role]
      : await roleRepository.rolesForUser(session.user.id);
    const role = roles.includes("admin")
      ? "admin"
      : roles.includes("user")
        ? "user"
        : undefined;
    const account: AuthenticatedAccount = {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      image: session.user.image,
      ...(role ? { role } : {}),
    };
    context.set("account", account);
    if (role) context.set("actor", { ...account, role });
    await next();
  };
}

/**
 * Wraps a guard so the account it resolved is also available as `account` (#302).
 *
 * The personal edition has one signed-in person and no session table, so its guard already knows
 * who it is; this only copies the answer to the variable the connect routes read. It is a wrapper,
 * not a second check: a request the guard refuses never reaches the copy.
 */
export function withAccount(
  guard: MiddlewareHandler<{ Variables: AppVariables }>,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    await guard(context, async () => {
      const actor = context.var.actor;
      if (actor && !context.var.account) {
        context.set("account", {
          id: actor.id,
          email: actor.email,
          name: actor.name,
          image: actor.image,
          role: actor.role,
        });
      }
      await next();
    });
  };
}
