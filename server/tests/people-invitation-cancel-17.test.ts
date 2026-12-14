/**
 * #17 — Cancel an open person invitation (`DELETE /api/admin/people/invitations/:id`).
 *
 * Tests:
 * 1. Admin cancels an open invitation -> 200 `{ cancelled: true, id }`, audit event recorded.
 * 2. Cancelled invitation link stops working (`GET /api/invitations?token=...` -> 404, `accept` fails).
 * 3. Non-admin receives 403 (same check as `resend`).
 * 4. Unknown or already-cancelled invitation returns 404.
 */

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import {
  InvitationError,
  type InvitationActor,
  type PeopleInvitations,
} from "../src/people/invitations";
import {
  createInvitationAcceptRoutes,
  createPeopleProvisioningRoutes,
} from "../src/people/provisioning-routes";
import type { PeopleStore } from "../src/people/store";

function createFakeInvitations() {
  const open = new Map<
    string,
    { id: string; email: string; role: "admin" | "user"; token: string }
  >();
  const auditEvents: AuditEventInput[] = [];

  const invitations = {
    async invite(
      actor: InvitationActor,
      input: { email?: unknown; role?: unknown },
    ) {
      const id = `invite_${open.size + 1}`;
      const token = `tok_${id}`;
      const email = String(input.email).toLowerCase();
      const role = (input.role === "admin" ? "admin" : "user") as
        | "admin"
        | "user";
      open.set(id, { id, email, role, token });
      auditEvents.push({
        eventType: "person.invited",
        targetType: "person",
        actorUserId: actor.id,
        payload: { email, role },
      });
      return {
        id,
        email,
        role,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        acceptUrl: `https://turno.example/accept-invitation?token=${token}`,
        emailSent: true,
        emailTransport: "log" as const,
      };
    },
    async cancel(actor: InvitationActor, id: string) {
      const row = open.get(id);
      if (!row) {
        throw new InvitationError(
          404,
          "invitation_not_found",
          "That invitation is no longer open.",
        );
      }
      open.delete(id);
      auditEvents.push({
        eventType: "person.invitation_cancelled",
        targetType: "person",
        actorUserId: actor.id,
        payload: { invitationId: row.id, email: row.email, role: row.role },
      });
      return {
        id: row.id,
        email: row.email,
        role: row.role,
        cancelled: true as const,
      };
    },
    async peek(token?: unknown) {
      for (const row of open.values()) {
        if (row.token === token) return { email: row.email };
      }
      return null;
    },
    async accept(input: { token?: unknown }) {
      for (const row of open.values()) {
        if (row.token === input.token) {
          open.delete(row.id);
          return { email: row.email, passwordAuth: true };
        }
      }
      throw new InvitationError(
        400,
        "invalid_invitation",
        "This invitation link is not valid or has expired.",
      );
    },
  } as unknown as PeopleInvitations;

  return { invitations, auditEvents };
}

describe("#17 Cancel open invitation", () => {
  test("admin cancels invitation, link dies, audit logs event, non-admin gets 403, missing gets 404", async () => {
    const { invitations, auditEvents } = createFakeInvitations();
    const store = {
      countActive: async () => 1,
      find: async () => undefined,
    } as unknown as PeopleStore;

    let actor = {
      id: "admin_1",
      email: "admin@example.com",
      name: "Admin",
      role: "admin" as "admin" | "user",
    };

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/admin/people",
      createPeopleProvisioningRoutes(
        { invitations, store, passwordAuth: true },
        async (c, next) => {
          c.set("actor", actor);
          return next();
        },
      ),
    );
    app.route(
      "/api/invitations",
      createInvitationAcceptRoutes({ invitations }),
    );

    // 1. Invite
    const inviteRes = await app.request("/api/admin/people/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "novo@example.com", role: "user" }),
    });
    expect(inviteRes.status).toBe(201);
    const { invitation } = (await inviteRes.json()) as {
      invitation: { id: string; acceptUrl: string };
    };
    const token = new URL(invitation.acceptUrl).searchParams.get("token")!;

    // Link works before cancel
    const peekBefore = await app.request(
      `/api/invitations?token=${encodeURIComponent(token)}`,
    );
    expect(peekBefore.status).toBe(200);

    // 2. Non-admin cannot cancel -> 403
    actor = {
      id: "member_1",
      email: "member@example.com",
      name: "Member",
      role: "user",
    };
    const denied = await app.request(
      `/api/admin/people/invitations/${invitation.id}`,
      { method: "DELETE" },
    );
    expect(denied.status).toBe(403);

    // 3. Admin cancels -> 200 + audit event
    actor = {
      id: "admin_1",
      email: "admin@example.com",
      name: "Admin",
      role: "admin",
    };
    const cancelled = await app.request(
      `/api/admin/people/invitations/${invitation.id}`,
      { method: "DELETE" },
    );
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({
      id: invitation.id,
      cancelled: true,
    });
    expect(
      auditEvents.some((e) => e.eventType === "person.invitation_cancelled"),
    ).toBe(true);

    // 4. Link is now dead (peek -> 404, accept -> 400)
    const peekAfter = await app.request(
      `/api/invitations?token=${encodeURIComponent(token)}`,
    );
    expect(peekAfter.status).toBe(404);

    const acceptAfter = await app.request("/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token,
        name: "Novo",
        password: "strong-password-123",
      }),
    });
    expect(acceptAfter.status).toBe(400);

    // 5. Cancelling again or unknown id -> 404
    const missing = await app.request(
      `/api/admin/people/invitations/${invitation.id}`,
      { method: "DELETE" },
    );
    expect(missing.status).toBe(404);
  });
});
