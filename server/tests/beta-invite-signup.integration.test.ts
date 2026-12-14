import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createAuditStore } from "../src/audit";
import { createAuth } from "../src/auth";
import type { AppVariables } from "../src/auth/guards";
import { createBetaInviteAuthRoutes } from "../src/beta/invite-auth-routes";
import { createBetaInviteStore } from "../src/beta/invites";
import { createWaitlistApproval } from "../src/beta/waitlist-approval";
import type { DeploymentConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  betaInvites,
  users,
  waitlistEntries,
} from "../src/db/schema";
import { createEmailService } from "../src/email";
import { createWaitlistAdminRoutes } from "../src/waitlist/routes";
import { createWaitlistStore } from "../src/waitlist/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `invite-${randomUUID()}`;
const baseUrl = "http://localhost:3001";
const admin = "admin@example.test";

afterEach(async () => {
  await database
    .delete(betaInvites)
    .where(sql`${betaInvites.email} like ${`${prefix}%`}`);
  await database.delete(users).where(sql`${users.email} like ${`${prefix}%`}`);
  await database
    .delete(waitlistEntries)
    .where(sql`${waitlistEntries.email} like ${`${prefix}%`}`);
});

afterAll(async () => {
  await database.$client.close();
});

function config(): DeploymentConfig {
  return {
    auth: {
      baseUrl,
      secret: "a-test-secret-at-least-32-characters-long",
      trustedOrigins: [baseUrl],
      initialAdminEmails: [admin],
      allowedEmailDomains: [],
      signupInviteOnly: true,
      password: true,
      signupInviteRequestUrl: "https://turno.test/acesso",
    },
    keyEncryptionKey: "a-test-key-encryption-key",
  } as DeploymentConfig;
}

function authApp() {
  const store = createBetaInviteStore(database);
  const auth = createAuth(
    config(),
    database,
    undefined,
    createAuditStore(database),
    {
      isInvited: (email) => store.isInvited(email),
      lookupInviteToken: (token) => store.checkToken(token),
      consumeInviteToken: (token, email) => store.consumeToken(token, email),
    },
  );
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/auth/invite",
    createBetaInviteAuthRoutes({
      store,
      auth,
      requestUrl: "https://turno.test/acesso",
    }),
  );
  app.all("/api/auth/*", (context) => auth.handler(context.req.raw));
  return { app, store };
}

async function signUp(
  app: Hono<{ Variables: AppVariables }>,
  input: { token: string; email: string; password?: string },
) {
  return app.request(`${baseUrl}/api/auth/invite/sign-up`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept-language": "pt-BR",
      origin: baseUrl,
    },
    body: JSON.stringify({
      token: input.token,
      email: input.email,
      password: input.password ?? "long-password-310",
      name: "Pessoa Convidada",
    }),
  });
}

/** The raw Better Auth endpoint, which is what a client without the invite screen would call. */
async function passwordSignUp(
  app: Hono<{ Variables: AppVariables }>,
  input: {
    email: string;
    language: "pt-BR" | "en";
    token?: string;
    ip?: string;
  },
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "accept-language": input.language,
    origin: baseUrl,
  };
  if (input.token !== undefined)
    headers["x-openbot-invite-token"] = input.token;
  // The raw route has Better Auth's own 3-per-10s door; each refusal case is a different
  // caller so exercising six of them does not turn the fourth into a rate-limit test.
  if (input.ip) headers["x-forwarded-for"] = input.ip;
  return app.request(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email: input.email,
      password: "long-password-310",
      name: "Pessoa Sem Convite",
    }),
  });
}

describe("an invitation link", () => {
  test("without a token the refusal is the closed beta, while a bad token or another address keeps the invitation wording", async () => {
    const { app, store } = authApp();
    const owner = `${prefix}-owner@example.test`;
    const wrongToken = "this-token-does-not-exist";
    const validForOwner = await store.createTokenInvite({
      email: owner,
      invitedBy: admin,
    });
    const cases = [
      {
        label: "no token pt-BR",
        language: "pt-BR" as const,
        email: `${prefix}-no-token-pt@example.test`,
        expected:
          "O Turno está em beta fechada. Peça acesso em https://turno.test/acesso",
      },
      {
        label: "no token en",
        language: "en" as const,
        email: `${prefix}-no-token-en@example.test`,
        expected:
          "Turno is in a closed beta. Request access at https://turno.test/acesso",
      },
      {
        label: "invalid token pt-BR",
        language: "pt-BR" as const,
        email: `${prefix}-bad-token-pt@example.test`,
        token: wrongToken,
        expected: "Este convite venceu ou já foi usado. Peça um novo convite.",
      },
      {
        label: "invalid token en",
        language: "en" as const,
        email: `${prefix}-bad-token-en@example.test`,
        token: wrongToken,
        expected:
          "This invitation has expired or was already used. Ask for a new invitation.",
      },
      {
        label: "other address pt-BR",
        language: "pt-BR" as const,
        email: `${prefix}-wrong-address-pt@example.test`,
        token: validForOwner.token,
        expected:
          "Este convite é para outro e-mail. Use o endereço que recebeu o convite.",
      },
      {
        label: "other address en",
        language: "en" as const,
        email: `${prefix}-wrong-address-en@example.test`,
        token: validForOwner.token,
        expected:
          "This invitation is for another email address. Use the address that received it.",
      },
    ];

    for (const [index, item] of cases.entries()) {
      const response = await passwordSignUp(app, {
        email: item.email,
        language: item.language,
        ip: `198.51.100.${index + 1}`,
        ...(item.token ? { token: item.token } : {}),
      });
      expect(response.status, item.label).toBe(403);
      expect(
        ((await response.json()) as { message: string }).message,
        item.label,
      ).toBe(item.expected);
    }

    expect(
      await database
        .select({ email: users.email })
        .from(users)
        .where(sql`${users.email} like ${`${prefix}%`}`),
    ).toHaveLength(0);

    const noTokenAudits = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        sql`${auditEvents.eventType} = 'session.refused'
          and ${auditEvents.payload}->>'email' like ${`${prefix}-no-token-%`}`,
      );
    expect(noTokenAudits).toHaveLength(2);
    for (const row of noTokenAudits)
      expect((row.payload as { reason?: string }).reason).toBe("not invited");

    const invitationAudits = await database
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        sql`${auditEvents.eventType} = 'session.refused'
          and (${auditEvents.payload}->>'email' like ${`${prefix}-bad-token-%`}
            or ${auditEvents.payload}->>'email' like ${`${prefix}-wrong-address-%`})`,
      );
    expect(invitationAudits).toHaveLength(0);
  });

  test("a valid token signs up that address, burns the token, and cannot be reused", async () => {
    const { app, store } = authApp();
    const email = `${prefix}-guest@example.test`;
    const created = await store.createTokenInvite({
      email,
      invitedBy: admin,
      note: "teste",
    });
    expect(
      (created.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000),
    ).toBeGreaterThan(6.9);
    const response = await signUp(app, { token: created.token, email });
    expect(response.status).toBe(200);
    const [saved] = await database
      .select({ email: users.email, emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email));
    expect(saved?.email).toBe(email);
    expect(saved?.emailVerified).toBe(true);
    expect(await store.checkToken(created.token)).toBeNull();
    expect(await store.consumeToken(created.token, email)).toBe(false);

    const reused = await signUp(app, { token: created.token, email });
    expect(reused.status).toBe(410);
    expect(((await reused.json()) as { error: string }).error).toBe(
      "invite_invalid",
    );
  });

  test("the provider leg can carry the same invitation as an HttpOnly cookie", async () => {
    const { app, store } = authApp();
    const email = `${prefix}-provider@example.test`;
    const created = await store.createTokenInvite({
      email,
      invitedBy: admin,
    });
    // No invitation header: this is the shape of a social callback, where the cookie the invite
    // screen set is what survives the round trip.
    const response = await app.request(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept-language": "pt-BR",
        origin: baseUrl,
        cookie: `openbot_beta_invite=${created.token}`,
      },
      body: JSON.stringify({
        email,
        password: "long-password-310",
        name: "Pessoa do Provedor",
      }),
    });
    expect(response.status).toBe(200);
    expect(await store.checkToken(created.token)).toBeNull();
    const [saved] = await database
      .select({ emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email));
    expect(saved?.emailVerified).toBe(true);
  });

  test("expired and other-address tokens are refused before any account exists", async () => {
    const { app, store } = authApp();
    const email = `${prefix}-other@example.test`;
    const expired = await store.createTokenInvite({
      email,
      invitedBy: admin,
      ttlMs: -1_000,
    });
    const expiredResponse = await signUp(app, {
      token: expired.token,
      email,
    });
    expect(expiredResponse.status).toBe(410);

    const valid = await store.createTokenInvite({
      email: `${prefix}-right@example.test`,
      invitedBy: admin,
    });
    const wrongAddress = await signUp(app, {
      token: valid.token,
      email: `${prefix}-wrong@example.test`,
    });
    expect(wrongAddress.status).toBe(403);
    expect(((await wrongAddress.json()) as { error: string }).error).toBe(
      "invite_email_mismatch",
    );
    expect(
      await database
        .select({ id: users.id })
        .from(users)
        .where(sql`${users.email} like ${`${prefix}%`}`),
    ).toHaveLength(0);
  });

  test("the read endpoint prefills the address and says when a link is spent", async () => {
    const { app, store } = authApp();
    const email = `${prefix}-read@example.test`;
    const created = await store.createTokenInvite({
      email,
      invitedBy: admin,
    });
    const read = await app.request(
      `${baseUrl}/api/auth/invite?token=${encodeURIComponent(created.token)}`,
      { headers: { "accept-language": "pt-BR" } },
    );
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      valid: true,
      email,
      requestUrl: "https://turno.test/acesso",
    });
    const cookie = read.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("openbot_beta_invite=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    await store.consumeToken(created.token, email);
    const spent = await app.request(
      `${baseUrl}/api/auth/invite?token=${encodeURIComponent(created.token)}`,
      { headers: { "accept-language": "pt-BR" } },
    );
    expect(spent.status).toBe(410);
    expect(await spent.json()).toMatchObject({
      valid: false,
      message: expect.stringContaining("venceu ou já foi usado"),
    });
  });
});

describe("approving a waitlist entry", () => {
  async function waitlistEntry(
    email: string,
    input: { origin?: string; locale?: string | null } = {},
  ) {
    return createWaitlistStore(database).create({
      origin: input.origin ?? "empresas-ia-inclusa",
      email,
      company: null,
      name: "Pessoa da Lista",
      contact: null,
      size: null,
      routine: null,
      whereRuns: null,
      locale: input.locale ?? null,
    });
  }

  function adminApp(emailService: ReturnType<typeof createEmailService>) {
    const invites = createBetaInviteStore(database);
    const approval = createWaitlistApproval({
      invites,
      email: emailService,
      appUrl: "https://app.turno.test",
    });
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/admin/lista-espera",
      createWaitlistAdminRoutes({
        store: createWaitlistStore(database),
        requireUser: async (context, next) => {
          context.set("actor", {
            id: "admin-id",
            email: admin,
            role: "admin",
          });
          await next();
        },
        approve: approval,
      }),
    );
    return { app, invites };
  }

  test("without a mail key the admin gets the link and the token is stored only as a hash", async () => {
    const email = `${prefix}-waitlist@example.test`;
    const entry = await waitlistEntry(email);
    const logs: unknown[] = [];
    const emailService = createEmailService({
      from: "Turno <convite@turno.test>",
      logSink: (line) => logs.push(line),
    });
    const { app, invites } = adminApp(emailService);
    const response = await app.request(
      `${baseUrl}/api/admin/lista-espera/${entry.id}/approve`,
      { method: "POST", headers: { "content-type": "application/json" } },
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      delivery: { configured: boolean; sent: boolean; link?: string };
    };
    expect(body.delivery).toMatchObject({
      configured: false,
      sent: false,
    });
    expect(body.delivery.link).toMatch(
      /^https:\/\/app\.turno\.test\/sign\?invite=/,
    );
    const token =
      new URL(body.delivery.link ?? "").searchParams.get("invite") ?? "";
    expect(token.length).toBeGreaterThan(30);
    expect(await invites.checkToken(token)).not.toBeNull();
    const [row] = await database
      .select({ hash: betaInvites.tokenHash })
      .from(betaInvites)
      .where(eq(betaInvites.email, email));
    expect(row?.hash).not.toBe(token);
    expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(body)).not.toContain("RESEND");
    expect(logs).toEqual([]);
  });

  test("with a mail key it sends through Resend and never echoes the key", async () => {
    const email = `${prefix}-resend@example.test`;
    const entry = await waitlistEntry(email);
    const calls: { url: string; authorization: string | null }[] = [];
    const emailService = createEmailService({
      apiKey: "re_secret_key_310",
      from: "Turno <convite@turno.test>",
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          authorization: new Headers(init?.headers).get("authorization"),
        });
        return Response.json({ id: "email-1" });
      }) as typeof fetch,
    });
    const { app } = adminApp(emailService);
    const response = await app.request(
      `${baseUrl}/api/admin/lista-espera/${entry.id}/approve`,
      { method: "POST", headers: { "content-type": "application/json" } },
    );
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain("re_secret_key_310");
    const body = JSON.parse(text) as {
      delivery: { configured: boolean; sent: boolean; link?: string };
    };
    expect(body.delivery).toEqual({ configured: true, sent: true });
    expect(calls).toEqual([
      {
        url: "https://api.resend.com/emails",
        authorization: "Bearer re_secret_key_310",
      },
    ]);
  });

  test("a site beta entry repeats without a second row and invites in its language", async () => {
    const email = `${prefix}-site-beta@example.test`;
    const store = createWaitlistStore(database);
    const first = await store.create({
      origin: "site-beta",
      email: email.toUpperCase(),
      company: null,
      name: null,
      contact: null,
      size: null,
      routine: null,
      whereRuns: null,
      locale: "en",
    });
    const repeated = await store.create({
      origin: "site-beta",
      email,
      company: null,
      name: null,
      contact: null,
      size: null,
      routine: null,
      whereRuns: null,
      locale: "pt-BR",
    });
    expect(repeated.id).toBe(first.id);
    const rows = await database
      .select({ email: waitlistEntries.email, locale: waitlistEntries.locale })
      .from(waitlistEntries)
      .where(
        and(
          eq(waitlistEntries.origin, "site-beta"),
          eq(waitlistEntries.email, email),
        ),
      );
    expect(rows).toEqual([{ email, locale: "en" }]);

    const sent: { subject: string; text: string }[] = [];
    const emailService = createEmailService({
      apiKey: "re_secret_key_310",
      from: "Turno <convite@turnoagents.com>",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const message = JSON.parse(String(init?.body)) as {
          subject: string;
          text: string;
        };
        sent.push({ subject: message.subject, text: message.text });
        return Response.json({ id: "email-2" });
      }) as typeof fetch,
    });
    const { app } = adminApp(emailService);
    const response = await app.request(
      `${baseUrl}/api/admin/lista-espera/${first.id}/approve`,
      { method: "POST", headers: { "content-type": "application/json" } },
    );
    expect(response.status).toBe(201);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Your Turno spot is open");
    expect(sent[0]?.text).toContain("It's your turn.");
    expect(sent[0]?.text).not.toContain("Você foi convidado");
  });

  test("behind a proxy the sign-up names the public origin, not the internal one", async () => {
    const internal = "http://turno-api:3001";
    const publicUrl = "https://app.turnoagents.com";
    const store = createBetaInviteStore(database);
    const base = config();
    const proxyConfig = {
      ...base,
      auth: {
        ...base.auth!,
        baseUrl: publicUrl,
        trustedOrigins: [publicUrl],
      },
    } as DeploymentConfig;
    const auth = createAuth(
      proxyConfig,
      database,
      undefined,
      createAuditStore(database),
      {
        isInvited: (email) => store.isInvited(email),
        lookupInviteToken: (token) => store.checkToken(token),
        consumeInviteToken: (token, email) => store.consumeToken(token, email),
      },
    );
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/auth/invite",
      createBetaInviteAuthRoutes({ store, auth, publicUrl }),
    );
    const email = `${prefix}-proxy@example.test`;
    const { token } = await store.createTokenInvite({
      email,
      invitedBy: admin,
    });
    const response = await app.request(`${internal}/api/auth/invite/sign-up`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: publicUrl,
      },
      body: JSON.stringify({
        token,
        email,
        password: "long-password-310",
        name: "Pessoa Atrás do Proxy",
      }),
    });
    expect(response.status).toBe(200);
    const [created] = await database
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    expect(created).toBeDefined();
  });
});
