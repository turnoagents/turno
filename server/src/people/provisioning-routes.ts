import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import {
  assertCanAddPersonUnderComputerProvider,
  SharedComputerMultiPersonError,
} from "../computer/shared-provider-guard";
import type { EmailStatus } from "../email";
import { InvitationError, type PeopleInvitations } from "./invitations";
import type { PeopleStore } from "./store";

function failure(context: Parameters<typeof requireAdmin>[0], error: unknown) {
  if (error instanceof SharedComputerMultiPersonError)
    return context.json(
      {
        error: error.code,
        message: error.message,
      },
      error.status,
    );
  if (error instanceof InvitationError)
    return context.json(
      {
        error: error.code,
        message: error.message,
        ...(error.retryAfterSeconds
          ? { retryAfterSeconds: error.retryAfterSeconds }
          : {}),
      },
      error.status,
    );
  throw error;
}

/** The create and invite routes the Admin screen has drawn since B2. Administrator-only. */
export function createPeopleProvisioningRoutes(
  deps: {
    invitations: PeopleInvitations;
    store: PeopleStore;
    passwordAuth: boolean;
    computerProviderIsolation?: string | null;
    /** Re-count the active people after a person is created (#772 r2). */
    onPersonActivated?: () => unknown;
  },
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const body = (await context.req.json().catch(() => null)) as {
      name?: unknown;
      email?: unknown;
      role?: unknown;
    } | null;
    try {
      await assertCanAddPersonUnderComputerProvider({
        providerIsolation: deps.computerProviderIsolation,
        envComputerProvider: process.env.COMPUTER_PROVIDER,
        countActive: () => deps.store.countActive(),
      });
      const created = await deps.invitations.createPerson(
        context.var.actor,
        body ?? {},
      );
      await deps.onPersonActivated?.();
      const person = await deps.store.find(created.id);
      if (!person) return context.json({ error: "person_not_found" }, 500);
      return context.json(
        {
          person,
          ...(created.invitation ? { invitation: created.invitation } : {}),
        },
        201,
      );
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.get("/invitations", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    try {
      const invitations = await deps.invitations.listOpen();
      return context.json({ invitations });
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.post("/invitations", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const body = (await context.req.json().catch(() => null)) as {
      email?: unknown;
      role?: unknown;
    } | null;
    try {
      await assertCanAddPersonUnderComputerProvider({
        providerIsolation: deps.computerProviderIsolation,
        envComputerProvider: process.env.COMPUTER_PROVIDER,
        countActive: () => deps.store.countActive(),
      });
      const invitation = await deps.invitations.invite(
        context.var.actor,
        body ?? {},
      );
      return context.json({ invitation }, 201);
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.post("/invitations/:id/resend", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    try {
      const invitation = await deps.invitations.resend(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json({ invitation });
    } catch (error) {
      return failure(context, error);
    }
  });

  routes.delete("/invitations/:id", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    try {
      const result = await deps.invitations.cancel(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json(result);
    } catch (error) {
      return failure(context, error);
    }
  });

  return routes;
}

/** Accepting a link happens before a session exists, so this router has no requireUser. */
export function createInvitationAcceptRoutes(deps: {
  invitations: PeopleInvitations;
  /** Re-count the active people after the invitation commits (#772 r2). */
  onPersonActivated?: () => unknown;
  /**
   * Reads the session the request carries, when there is an identity provider. A public route can
   * still be opened by a browser that is signed in, and accepting there would leave the wrong
   * person as the session; the route refuses instead of trusting the screen alone.
   */
  currentUser?: (headers: Headers) => Promise<{ id: string } | null>;
}) {
  const routes = new Hono();
  /*
   * What the link knows before the form: the invited address, or nothing. Public, like `accept`,
   * and it answers the same sentence for a made-up token and a spent one, so it says nothing about
   * addresses that were never invited.
   */
  routes.get("/", async (context) => {
    const token = context.req.query("token");
    const found = await deps.invitations.peek(token);
    if (!found)
      return context.json(
        {
          error: "invalid_invitation",
          message: "This invitation link is not valid or has expired.",
        },
        404,
      );
    return context.json({ email: found.email });
  });
  routes.post("/accept", async (context) => {
    if (deps.currentUser) {
      const person = await deps.currentUser(context.req.raw.headers);
      if (person)
        return context.json(
          {
            code: "signed_in_as_other",
            error:
              "You're already signed in. Sign out before accepting this invitation.",
          },
          409,
        );
    }
    const body = (await context.req.json().catch(() => null)) as {
      token?: unknown;
      name?: unknown;
      password?: unknown;
    } | null;
    try {
      const accepted = await deps.invitations.accept(body ?? {});
      await deps.onPersonActivated?.();
      return context.json({ ok: true, email: accepted.email });
    } catch (error) {
      if (error instanceof InvitationError)
        return context.json(
          { error: error.code, message: error.message },
          error.status,
        );
      throw error;
    }
  });
  return routes;
}

/** What Admin > People shows about the transport, never the key. */
export function emailStatusBody(status: EmailStatus) {
  return {
    configured: status.configured,
    transport: status.transport,
    from: status.from,
    testDomain: status.testDomain,
  };
}
