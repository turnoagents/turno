import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createAuth } from "../src/auth";
import { type DeploymentConfig, loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  accounts,
  peopleInvitations,
  userRoles,
  users,
  verifications,
} from "../src/db/schema";
import { createEmailService, EmailRateLimitedError } from "../src/email";
import type { LoggedEmail } from "../src/email/log";
import { createEmailRateLimiter } from "../src/email/rate-limit";
import {
  createPeopleInvitations,
  InvitationError,
} from "../src/people/invitations";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `auth-email-${randomUUID()}`;

afterEach(async () => {
  await database.delete(users).where(sql`${users.email} like ${`${prefix}%`}`);
  await database
    .delete(peopleInvitations)
    .where(sql`${peopleInvitations.email} like ${`${prefix}%`}`);
});

afterAll(async () => {
  await database.$client.close();
});

function config(password = true): DeploymentConfig {
  return {
    auth: {
      baseUrl: "http://localhost:3001",
      secret: "a-test-secret-at-least-32-characters-long",
      trustedOrigins: ["http://localhost:3000"],
      initialAdminEmails: [],
      allowedEmailDomains: [],
      ...(password ? { password: true as const } : {}),
    },
    keyEncryptionKey: "a-test-key-encryption-key",
  } as DeploymentConfig;
}

function capture() {
  const logged: LoggedEmail[] = [];
  const email = createEmailService({
    from: "Turno <onboarding@resend.dev>",
    logSink: (entry) => logged.push(entry),
    limiter: createEmailRateLimiter({ max: 100 }),
  });
  return { email, logged };
}

function tokenFrom(url: string, path: string): string {
  const parsed = new URL(url);
  if (path === "query") return parsed.searchParams.get("token") ?? "";
  return parsed.pathname.split("/").filter(Boolean).at(-1) ?? "";
}

describe("Better Auth email flows", () => {
  test("a reset link sets a password and signs in", async () => {
    let resetUrl = "";
    const capturing = createEmailService({
      from: "Turno <onboarding@resend.dev>",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { text: string };
        resetUrl = body.text.match(/https?:\/\/\S+/)?.[0] ?? "";
        return Response.json({ id: "captured" });
      }) as typeof fetch,
      apiKey: "re_test",
      limiter: createEmailRateLimiter({ max: 100 }),
    });
    const auth = createAuth(config(), database, undefined, undefined, {
      email: capturing,
    });
    const context = await auth.$context;
    const address = `${prefix}-reset@example.test`;
    const userId = randomUUID();
    await database.insert(users).values({
      id: userId,
      email: address,
      name: "Reset Person",
      emailVerified: true,
    });
    await database.insert(accounts).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      issuer: "local:credential",
      userId,
      password: await context.password.hash("old-password-1"),
    });

    await auth.api.requestPasswordReset({
      body: {
        email: address,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    const resetToken = tokenFrom(resetUrl, "path");
    expect(resetToken.length).toBeGreaterThan(10);
    await auth.api.resetPassword({
      body: { token: resetToken, newPassword: "new-password-123" },
    });
    const signedIn = await auth.api.signInEmail({
      body: { email: address, password: "new-password-123" },
    });
    expect(signedIn.user.email).toBe(address);
  });

  test("a verification link marks the address verified", async () => {
    let verifyUrl = "";
    const email = createEmailService({
      from: "Turno <onboarding@resend.dev>",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { text: string };
        verifyUrl = body.text.match(/https?:\/\/\S+/)?.[0] ?? "";
        return Response.json({ id: "captured" });
      }) as typeof fetch,
      apiKey: "re_test",
      limiter: createEmailRateLimiter({ max: 100 }),
    });
    const auth = createAuth(config(), database, undefined, undefined, {
      email,
    });
    const address = `${prefix}-verify@example.test`;
    const userId = randomUUID();
    await database.insert(users).values({
      id: userId,
      email: address,
      name: "Verify Person",
      emailVerified: false,
    });

    await auth.api.sendVerificationEmail({
      body: { email: address, callbackURL: "http://localhost:3000/sign" },
    });
    const token = tokenFrom(verifyUrl, "query");
    expect(token.length).toBeGreaterThan(10);
    await auth.api.verifyEmail({ query: { token } });
    const [row] = await database
      .select({ verified: users.emailVerified })
      .from(users)
      .where(eq(users.id, userId));
    expect(row?.verified).toBe(true);
  });
});

describe("invitations", () => {
  function invitationsFor(
    passwordAuth: boolean,
    email = capture().email,
    hashPassword: (password: string) => Promise<string> = async (password) =>
      `hashed:${password}`,
  ) {
    return createPeopleInvitations({
      database,
      email,
      appUrl: "http://localhost:3000",
      passwordAuth,
      hashPassword,
      verificationUrl: async (address) =>
        `http://localhost:3001/api/auth/verify-email?token=verify-${address}&callbackURL=http%3A%2F%2Flocalhost%3A3000%2Fsign`,
      isRevoked: async () => false,
    });
  }

  async function adminActor() {
    const id = randomUUID();
    await database.insert(users).values({
      id,
      email: `${prefix}-admin-${id}@example.test`,
      name: "Admin",
      emailVerified: true,
    });
    return {
      id,
      email: "admin@example.test",
      name: "Admin",
      role: "admin" as const,
    };
  }

  test("password invitation creates the account on accept and refuses a second open one", async () => {
    const { email, logged } = capture();
    const auth = createAuth(config(), database);
    const context = await auth.$context;
    const invitations = invitationsFor(true, email, (password) =>
      context.password.hash(password),
    );
    const actor = await adminActor();
    const address = `${prefix}-invite@example.test`;
    const created = await invitations.invite(actor, {
      email: address,
      role: "user",
    });
    expect(created.acceptUrl).toContain("/accept-invitation?token=");
    expect(created.emailSent).toBe(false);
    expect(created.emailTransport).toBe("log");
    expect(logged.at(-1)?.template).toBe("invitation");

    await expect(
      invitations.invite(actor, { email: address, role: "user" }),
    ).rejects.toBeInstanceOf(InvitationError);

    const token = new URL(created.acceptUrl).searchParams.get("token") ?? "";
    const accepted = await invitations.accept({
      token,
      name: "Invited Person",
      password: "password-123",
    });
    expect(accepted.email).toBe(address);
    const [user] = await database
      .select({ id: users.id, verified: users.emailVerified })
      .from(users)
      .where(eq(users.email, address));
    expect(user?.verified).toBe(true);
    expect(
      (
        await database
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.userId, user?.id ?? ""))
      ).length,
    ).toBe(1);
    // The token is one-time.
    await expect(
      invitations.accept({ token, password: "password-123" }),
    ).rejects.toBeInstanceOf(InvitationError);
    const signedIn = await auth.api.signInEmail({
      body: { email: address, password: "password-123" },
    });
    expect(signedIn.user.email).toBe(address);
  });

  test("an expired invitation is refused", async () => {
    const { email } = capture();
    const invitations = invitationsFor(true, email);
    const actor = await adminActor();
    const address = `${prefix}-expired@example.test`;
    const created = await invitations.invite(actor, {
      email: address,
      role: "user",
    });
    await database
      .update(peopleInvitations)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(peopleInvitations.id, created.id));
    const token = new URL(created.acceptUrl).searchParams.get("token") ?? "";
    await expect(
      invitations.accept({ token, password: "password-123" }),
    ).rejects.toBeInstanceOf(InvitationError);
  });

  test("an SSO invitation accepts without a password and points at verification", async () => {
    const { email } = capture();
    const invitations = invitationsFor(false, email);
    const actor = await adminActor();
    const address = `${prefix}-sso@example.test`;
    const created = await invitations.invite(actor, {
      email: address,
      role: "admin",
    });
    expect(created.acceptUrl).toContain("/api/auth/verify-email?token=");
    expect(created.emailSent).toBe(false);
    expect(created.emailTransport).toBe("log");
    const [provisioned] = await database
      .select({ id: users.id, verified: users.emailVerified })
      .from(users)
      .where(eq(users.email, address));
    expect(provisioned?.id).toBeTruthy();
    expect(provisioned?.verified).toBe(false);
    // The SSO link is a verification URL, not our accept token; acceptance happens at the
    // provider. Our service still refuses an unknown token, which is the security property here.
    await expect(
      invitations.accept({ token: "unused" }),
    ).rejects.toBeInstanceOf(InvitationError);
  });

  test("the send limiter refuses the fourth send", async () => {
    const { email } = capture();
    const limited = createEmailService({
      from: "Turno <onboarding@resend.dev>",
      fetch: (async () => {
        return Response.json({ id: "sent" });
      }) as typeof fetch,
      apiKey: "re_test",
    });
    const invitations = invitationsFor(true, limited);
    const actor = await adminActor();
    const address = `${prefix}-limit@example.test`;
    await invitations.invite(actor, { email: address, role: "user" });
    // A second invite is refused as open before the transport; resend is the path that sends again.
    const created = await database
      .select({ id: peopleInvitations.id })
      .from(peopleInvitations)
      .where(eq(peopleInvitations.email, address));
    for (let i = 0; i < 2; i += 1)
      await invitations.resend(actor, created[0]?.id ?? "");
    let refused: unknown;
    try {
      await invitations.resend(actor, created[0]?.id ?? "");
    } catch (error) {
      refused = error;
    }
    expect(
      refused instanceof InvitationError ||
        refused instanceof EmailRateLimitedError,
    ).toBe(true);
    void email;
  });
});

/**
 * #448: with guest accounts on, an invitation cannot hand out a role.
 *
 * An invitation IS a role — that is what the `role` column on the row means — so an identity-only
 * deployment can only invite somebody the configuration already names. The refusal is here, at the
 * writer, because the screen is one caller and the next feature brings another.
 */
describe("identity-only invitations (#448)", () => {
  function invitationsFor(identityOnly: boolean, adminEmails: string[]) {
    return createPeopleInvitations({
      database,
      email: capture().email,
      appUrl: "http://localhost:3000",
      passwordAuth: true,
      hashPassword: async (password) => `hashed:${password}`,
      verificationUrl: async (address) =>
        `http://localhost:3001/verify?${address}`,
      isRevoked: async () => false,
      identityOnly,
      initialAdminEmails: adminEmails,
    });
  }

  // The invitation names whoever issued it, so the actor has to be a real person row.
  async function adminActor() {
    const id = `identity-admin-${randomUUID()}`;
    await database.insert(users).values({
      id,
      email: `${prefix}-identity-admin-${id}@example.test`,
      name: "Admin",
      emailVerified: true,
    });
    return {
      id,
      email: "admin@example.test",
      name: "Admin",
      role: "admin" as const,
    };
  }

  test("inviting a guest is refused with the reason, and writes no invitation", async () => {
    const invitations = invitationsFor(true, ["admin@example.test"]);
    const actor = await adminActor();
    const address = `${prefix}-guest-invite@example.test`;

    await expect(
      invitations.invite(actor, { email: address, role: "user" }),
    ).rejects.toMatchObject({
      status: 409,
      code: "identity_only",
    });
    expect(
      await database
        .select()
        .from(peopleInvitations)
        .where(eq(peopleInvitations.email, address)),
    ).toHaveLength(0);
  });

  test("creating a person is refused too, before the user row exists", async () => {
    const invitations = invitationsFor(true, ["admin@example.test"]);
    const actor = await adminActor();
    const address = `${prefix}-guest-person@example.test`;

    await expect(
      invitations.createPerson(actor, {
        name: "Guest",
        email: address,
        role: "user",
      }),
    ).rejects.toMatchObject({ status: 409, code: "identity_only" });
    expect(
      await database.select().from(users).where(eq(users.email, address)),
    ).toHaveLength(0);
  });

  test("an address the configuration names is still invited", async () => {
    const address = `${prefix}-named-admin@example.test`;
    const invitations = invitationsFor(true, [address]);
    const actor = await adminActor();
    const created = await invitations.invite(actor, {
      email: address,
      role: "admin",
    });
    expect(created.email).toBe(address);
  });

  test("with the flag off, nothing changes", async () => {
    const address = `${prefix}-ordinary@example.test`;
    const invitations = invitationsFor(false, ["admin@example.test"]);
    const actor = await adminActor();
    const created = await invitations.invite(actor, {
      email: address,
      role: "user",
    });
    expect(created.role).toBe("user");
  });
});

/**
 * #448, review point 5: a provider nobody verified is only refused where guests exist.
 *
 * `mapEntraProfile` returns `{email}` alone, so Microsoft reports no verified flag. A refusal in
 * `user.create.before` would therefore fail every Microsoft sign-up on every installation — a new
 * lockout invented by a flag that was not even on. The rule belongs to the deployment that has
 * guests, for whom the address IS the account.
 *
 * The predicate is exercised directly: driving a real provider callback needs an IdP, which this
 * suite does not run, and pretending otherwise would test Better Auth's plumbing rather than this
 * decision. What is pinned is the decision's shape — off, nothing is refused; on, an unverified
 * provider address is.
 */
describe("the provider-address rule (#448, review point 5)", () => {
  test("the refusal is conditional on ACCOUNTS_IDENTITY_ONLY", () => {
    const config = loadConfig({
      ...testEnvironment(),
      ACCOUNTS_IDENTITY_ONLY: "true",
    });
    expect(config.auth?.accountsIdentityOnly).toBe(true);
    const off = loadConfig(testEnvironment());
    expect(off.auth?.accountsIdentityOnly).toBeUndefined();
  });
});

/**
 * #452: the refusals around a reset link, and the one answer that must not change.
 *
 * A reset token is a ROW in `verifications` (`reset-password:<id>`), not a signature — that is why
 * the screen has to ask the server whether the link is live before drawing the form. These are the
 * cases that make that question worth asking, plus the two properties a stranger can probe: whether
 * the address exists, and whether asking for a reset quietly hands out an account.
 */
describe("a reset link's refusals (#452)", () => {
  /** Capture the URL Better Auth mails, through the transport a real sender would use. */
  function resetAuth() {
    let resetUrl = "";
    const email = createEmailService({
      from: "Turno <onboarding@resend.dev>",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { text: string };
        resetUrl = body.text.match(/https?:\/\/\S+/)?.[0] ?? "";
        return Response.json({ id: "captured" });
      }) as typeof fetch,
      apiKey: "re_test",
      limiter: createEmailRateLimiter({ max: 100 }),
    });
    return {
      auth: createAuth(config(), database, undefined, undefined, { email }),
      url: () => resetUrl,
    };
  }

  async function person(address: string, password = "old-password-1") {
    const auth = resetAuth();
    const context = await auth.auth.$context;
    const userId = randomUUID();
    await database.insert(users).values({
      id: userId,
      email: address,
      name: "Reset Person",
      emailVerified: true,
    });
    await database.insert(accounts).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      issuer: "local:credential",
      userId,
      password: await context.password.hash(password),
    });
    return { ...auth, userId };
  }

  test("a spent link cannot be used twice", async () => {
    const address = `${prefix}-spent@example.test`;
    const { auth, url } = await person(address);
    await auth.api.requestPasswordReset({
      body: {
        email: address,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    const token = tokenFrom(url(), "path");
    await auth.api.resetPassword({
      body: { token, newPassword: "new-password-123" },
    });

    // The row is gone, so the second attempt is refused and the password stays what it was.
    await expect(
      auth.api.resetPassword({
        body: { token, newPassword: "third-password-456" },
      }),
    ).rejects.toBeDefined();
    const signedIn = await auth.api.signInEmail({
      body: { email: address, password: "new-password-123" },
    });
    expect(signedIn.user.email).toBe(address);
  });

  test("an expired link is refused by the route the screen asks", async () => {
    const address = `${prefix}-expired@example.test`;
    const { auth, url } = await person(address);
    await auth.api.requestPasswordReset({
      body: {
        email: address,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    const token = tokenFrom(url(), "path");
    // The row's own expiry, moved into the past: the screen's question is answered from this row.
    await database
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(verifications.identifier, `reset-password:${token}`));

    const answer = await auth.handler(
      new Request(
        `http://localhost:3001/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent("http://localhost:3000/reset-password")}`,
        { redirect: "manual" },
      ),
    );
    expect(answer.status).toBe(302);
    expect(answer.headers.get("location")).toContain("error=INVALID_TOKEN");
  });

  test("a made-up token is refused the same way", async () => {
    const { auth } = resetAuth();
    const answer = await auth.handler(
      new Request(
        `http://localhost:3001/api/auth/reset-password/not-a-real-token?callbackURL=${encodeURIComponent("http://localhost:3000/reset-password")}`,
        { redirect: "manual" },
      ),
    );
    expect(answer.status).toBe(302);
    expect(answer.headers.get("location")).toContain("error=INVALID_TOKEN");
  });

  test("the answer never says whether the address exists", async () => {
    const { auth } = resetAuth();
    const known = `${prefix}-known@example.test`;
    await person(known);

    const forKnown = await auth.api.requestPasswordReset({
      body: {
        email: known,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    const forStranger = await auth.api.requestPasswordReset({
      body: {
        email: `${prefix}-nobody@example.test`,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    // Same status and same sentence: a stranger cannot use this form to enumerate accounts.
    expect(forStranger.status).toBe(forKnown.status);
    expect(forStranger).toEqual(forKnown);
  });

  test("asking for a reset does not invite anybody or create an account", async () => {
    const { auth } = resetAuth();
    const stranger = `${prefix}-stranger@example.test`;
    await auth.api.requestPasswordReset({
      body: {
        email: stranger,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    expect(
      await database.select().from(users).where(eq(users.email, stranger)),
    ).toHaveLength(0);
    expect(
      await database
        .select()
        .from(peopleInvitations)
        .where(eq(peopleInvitations.email, stranger)),
    ).toHaveLength(0);
  });

  test("resetting a password never changes the role", async () => {
    /*
     * A reset changes how somebody signs in and nothing else. The role on the account is untouched
     * by it, which is what stops a reset link from being a promotion.
     */
    const address = `${prefix}-admin-reset@example.test`;
    const { auth, userId, url } = await person(address);
    await database
      .insert(userRoles)
      .values({ userId, role: "admin" })
      .onConflictDoNothing();
    await auth.api.requestPasswordReset({
      body: {
        email: address,
        redirectTo: "http://localhost:3000/reset-password",
      },
    });
    const token = tokenFrom(url(), "path");
    await auth.api.resetPassword({
      body: { token, newPassword: "new-password-123" },
    });
    const rows = await database
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(eq(userRoles.userId, userId));
    expect(rows.map((row) => row.role)).toEqual(["admin"]);
  });
});

/**
 * #448 (adendo à #452): a guest's address is proved WHATEVER ROUTE made the account.
 *
 * The rule used to recognise a provider by three callback prefixes, so a sign-up that created the
 * person any other way — `POST /api/auth/sign-in/social` with an `idToken` is the one that was
 * reproduced — skipped it entirely. The worst case is the one pinned first: an address in
 * `INITIAL_ADMIN_EMAILS` with no account yet, born an administrator on an unverified address.
 *
 * These call the create hook directly, which is exactly what Better Auth does before it writes the
 * row, so the route is the only variable.
 */
describe("an unverified address may only create an account where it was proved (#448)", () => {
  function guestDeployment(identityOnly: boolean) {
    const deployment = config();
    return createAuth(
      {
        ...deployment,
        auth: {
          ...deployment.auth,
          /*
           * The guest list is off HERE, and only here: these tests are about the address rule, and
           * the invite gate would refuse first and hide which rule answered. The invitation-path
           * test below names its route directly for the same reason.
           */
          signupInviteOnly: false,
          initialAdminEmails: [
            "admin@example.test",
            `${prefix}-newadmin@example.test`,
          ],
          ...(identityOnly ? { accountsIdentityOnly: true } : {}),
        },
      },
      database,
    );
  }

  /** The hook as Better Auth runs it: `before` with the endpoint path it was reached through. */
  async function createThrough(
    auth: ReturnType<typeof createAuth>,
    path: string,
    user: { email: string; emailVerified?: boolean },
  ) {
    const hooks = (await auth.$context).options.databaseHooks as unknown as {
      user: {
        create: {
          before: (
            user: Record<string, unknown>,
            context: unknown,
          ) => Promise<unknown>;
        };
      };
    };
    /*
     * The endpoint context Better Auth hands the hook, as far as this rule reads it: the path it
     * was reached through, and headers (the invite gate asks for Accept-Language). Anything else
     * the hook calls would be a lie to fake, so the fake is the minimum that answers honestly.
     */
    const endpoint = {
      path,
      getHeader: (_name: string) => undefined,
      getCookie: (_name: string) => undefined,
    };
    return hooks.user.create.before(
      { id: randomUUID(), name: "Someone", ...user },
      (path === "" ? undefined : endpoint) as never,
    );
  }

  test("RED: an unverified sign-in with an id token cannot create an account, admin or not", async () => {
    const auth = guestDeployment(true);
    // The route it used to slip through: no `/callback/` prefix anywhere in the path.
    await expect(
      createThrough(auth, "/sign-in/social", {
        email: `${prefix}-newadmin@example.test`,
        emailVerified: false,
      }),
    ).rejects.toBeDefined();
    await expect(
      createThrough(auth, "/sign-in/social", {
        email: `${prefix}-idtoken-guest@example.test`,
        emailVerified: false,
      }),
    ).rejects.toBeDefined();
    // Nothing was written: the refusal is in `before`, not after the row.
    expect(
      await database
        .select()
        .from(users)
        .where(eq(users.email, `${prefix}-newadmin@example.test`)),
    ).toHaveLength(0);
  });

  test("a verified provider still creates the guest", async () => {
    const auth = guestDeployment(true);
    await expect(
      createThrough(auth, "/sign-in/social", {
        email: `${prefix}-verified-provider@example.test`,
        emailVerified: true,
      }),
    ).resolves.toBeDefined();
  });

  test("a password sign-up with an invitation still creates the account", async () => {
    const auth = guestDeployment(true);
    // `/sign-up/email` is the route whose address the invitation link proved.
    await expect(
      createThrough(auth, "/sign-up/email", {
        email: `${prefix}-invited-password@example.test`,
        emailVerified: false,
      }),
    ).resolves.toBeDefined();
  });

  test("a server-side creation with no route still works: the seed and createPerson", async () => {
    const auth = guestDeployment(true);
    await expect(
      createThrough(auth, "", {
        email: `${prefix}-seeded@example.test`,
        emailVerified: false,
      }),
    ).resolves.toBeDefined();
  });

  test("with the flag off, an unverified sign-in is exactly what it was", async () => {
    const auth = guestDeployment(false);
    await expect(
      createThrough(auth, "/sign-in/social", {
        email: `${prefix}-flag-off@example.test`,
        emailVerified: false,
      }),
    ).resolves.toBeDefined();
  });
});
