import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createBetaInviteResendRoutes } from "../src/beta/invite-routes";
import { createBetaInviteStore } from "../src/beta/invites";
import { createWaitlistApproval } from "../src/beta/waitlist-approval";
import { createDatabase } from "../src/db/client";
import { betaInvites, waitlistEntries } from "../src/db/schema";
import { createEmailService } from "../src/email";
import { createWaitlistStore } from "../src/waitlist/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `resend-${randomUUID()}`;
const adminEmail = `${prefix}-admin@example.test`;
const baseUrl = "https://app.turno.test";

afterEach(async () => {
  await database
    .delete(betaInvites)
    .where(sql`${betaInvites.email} like ${`${prefix}%`}`);
  await database
    .delete(waitlistEntries)
    .where(sql`${waitlistEntries.email} like ${`${prefix}%`}`);
});

afterAll(async () => {
  await database.$client.close();
});

function signedIn(
  role: "admin" | "user",
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: `${prefix}-${role}`,
      email: role === "admin" ? adminEmail : `${prefix}-user@example.test`,
      role,
    });
    await next();
  };
}

function appFor(
  store: ReturnType<typeof createBetaInviteStore>,
  options: {
    role: "admin" | "user";
    email: ReturnType<typeof createEmailService>;
    waitlist?: ReturnType<typeof createWaitlistStore>;
    auditStore?: AuditStore;
  },
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/beta/invites",
    createBetaInviteResendRoutes(
      {
        store,
        email: options.email,
        appUrl: baseUrl,
        ...(options.waitlist ? { waitlist: options.waitlist } : {}),
        ...(options.auditStore ? { auditStore: options.auditStore } : {}),
      },
      signedIn(options.role),
    ),
  );
  return app;
}

function logEmail() {
  return createEmailService({
    from: "Turno <convite@turno.test>",
    logSink: () => undefined,
  });
}

function waitlistEntry(
  email: string,
  input: { origin?: string; name?: string | null; locale?: string | null } = {},
) {
  return createWaitlistStore(database).create({
    origin: input.origin ?? "site-beta",
    email,
    company: null,
    name: input.name ?? "Maya",
    contact: null,
    size: null,
    routine: null,
    whereRuns: null,
    locale: input.locale ?? "en",
  });
}

describe("resenting a beta invitation", () => {
  test("replaces the old token and returns the approval's response shape", async () => {
    const store = createBetaInviteStore(database);
    const email = `${prefix}-token@example.test`;
    const old = await store.createTokenInvite({
      email,
      invitedBy: adminEmail,
      note: "lista de espera: site-beta",
    });
    await waitlistEntry(email);
    const app = appFor(store, {
      role: "admin",
      email: logEmail(),
      waitlist: createWaitlistStore(database),
    });

    const response = await app.request(
      `/api/beta/invites/${encodeURIComponent(email)}/resend`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      invite: { email: string; expiresAt: string };
      delivery: { configured: boolean; sent: boolean; link?: string };
    };
    expect(body.invite.email).toBe(email);
    expect(
      (new Date(body.invite.expiresAt).getTime() - Date.now()) /
        (24 * 60 * 60 * 1000),
    ).toBeGreaterThan(6.9);
    expect(body.delivery).toMatchObject({ configured: false, sent: false });
    const link = new URL(body.delivery.link ?? "");
    const token = link.searchParams.get("invite") ?? "";
    expect(link.origin + link.pathname).toBe("https://app.turno.test/sign");
    expect(token.length).toBeGreaterThan(30);
    expect(await store.checkToken(old.token)).toBeNull();
    expect(await store.checkToken(token)).toMatchObject({ email });
  });

  test("sends the waitlist voice in the saved language and audits the resend", async () => {
    const store = createBetaInviteStore(database);
    const email = `${prefix}-voice@example.test`;
    await store.createTokenInvite({
      email,
      invitedBy: adminEmail,
      note: "lista de espera: site-beta",
    });
    await waitlistEntry(email, { locale: "en", name: "Maya" });
    const sent: { subject: string; text: string }[] = [];
    const audit: {
      eventType?: string;
      actorUserId?: string;
      payload?: Record<string, unknown>;
    }[] = [];
    const emailService = createEmailService({
      apiKey: "re_secret_key_314",
      from: "Turno <convite@turno.test>",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const message = JSON.parse(String(init?.body)) as {
          subject: string;
          text: string;
        };
        sent.push({ subject: message.subject, text: message.text });
        return Response.json({ id: "email-1" });
      }) as typeof fetch,
    });
    const app = appFor(store, {
      role: "admin",
      email: emailService,
      waitlist: createWaitlistStore(database),
      auditStore: {
        insert: async (event) => {
          audit.push(
            event as {
              eventType?: string;
              actorUserId?: string;
              payload?: Record<string, unknown>;
            },
          );
        },
      } as unknown as AuditStore,
    });

    const response = await app.request(
      `/api/beta/invites/${encodeURIComponent(email)}/resend`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      delivery: { configured: true, sent: true },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Your Turno spot is open");
    expect(sent[0]?.text).toContain(
      "Maya, you were on the Turno beta waitlist, and your spot is open.",
    );
    expect(sent[0]?.text).not.toContain("Chegou a sua vez.");

    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      eventType: "person.invited",
      actorUserId: `${prefix}-admin`,
      payload: {
        email,
        source: "beta_invite",
        resent: true,
      },
    });
  });

  test("a manual invite keeps the ordinary invitation voice", async () => {
    const store = createBetaInviteStore(database);
    const email = `${prefix}-manual@example.test`;
    await store.createTokenInvite({
      email,
      invitedBy: adminEmail,
      note: "convite manual",
    });
    const sent: { subject: string; text: string }[] = [];
    const emailService = createEmailService({
      apiKey: "re_secret_key_314",
      from: "Turno <convite@turno.test>",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const message = JSON.parse(String(init?.body)) as {
          subject: string;
          text: string;
        };
        sent.push({ subject: message.subject, text: message.text });
        return Response.json({ id: "email-2" });
      }) as typeof fetch,
    });
    const app = appFor(store, { role: "admin", email: emailService });
    const response = await app.request(
      `/api/beta/invites/${encodeURIComponent(email)}/resend`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(sent[0]?.subject).toBe("Convite para o Turno · Invitation to Turno");
    expect(sent[0]?.text).toContain(`${adminEmail} convidou você`);
    expect(sent[0]?.text).toContain(`${adminEmail} invited you`);
    expect(sent[0]?.text).not.toContain("beta waitlist");
  });

  test("an address outside beta_invites is 404 and writes nothing", async () => {
    const audit: unknown[] = [];
    const app = appFor(createBetaInviteStore(database), {
      role: "admin",
      email: logEmail(),
      auditStore: {
        insert: async (event) => {
          audit.push(event);
        },
      } as unknown as AuditStore,
    });
    const response = await app.request(
      `/api/beta/invites/${encodeURIComponent(`${prefix}-missing@example.test`)}/resend`,
      { method: "POST" },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: "invite_not_found",
    });
    expect(audit).toHaveLength(0);
  });

  test("a non-administrator is refused and the old token stays valid", async () => {
    const store = createBetaInviteStore(database);
    const email = `${prefix}-forbidden@example.test`;
    const old = await store.createTokenInvite({
      email,
      invitedBy: adminEmail,
    });
    const app = appFor(store, { role: "user", email: logEmail() });
    const response = await app.request(
      `/api/beta/invites/${encodeURIComponent(email)}/resend`,
      { method: "POST" },
    );
    expect(response.status).toBe(403);
    expect(await store.checkToken(old.token)).not.toBeNull();
  });

  test("the approval writes the same audit event without the resend mark", async () => {
    const store = createBetaInviteStore(database);
    const email = `${prefix}-approval-audit@example.test`;
    const audit: { eventType?: string; payload?: Record<string, unknown> }[] =
      [];
    const approval = createWaitlistApproval({
      invites: store,
      email: logEmail(),
      appUrl: baseUrl,
      auditStore: {
        insert: async (event) => {
          audit.push(
            event as { eventType?: string; payload?: Record<string, unknown> },
          );
        },
      } as unknown as AuditStore,
    });
    await approval({
      actor: { id: `${prefix}-admin`, email: adminEmail },
      entry: {
        email,
        name: "Maya",
        origin: "site-beta",
        locale: "en",
      },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      eventType: "person.invited",
      payload: { email, source: "beta_invite" },
    });
    expect(audit[0]?.payload).not.toHaveProperty("resent");
  });
});
