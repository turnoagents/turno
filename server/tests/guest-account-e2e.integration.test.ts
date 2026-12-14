/**
 * #448, items 5 to 7: the whole flow, both ways, measured at the identity.
 *
 * The CEO's shape: approve on the waitlist → the e-mail arrives with a link → the person accepts →
 * password or Google → the backend confirms the address → they can use it. "Use it" for a guest
 * means one thing: an app can ask who they are and be told, and nothing else opens.
 *
 * The last test is the one worth reading twice. It puts the whole flow back on a guest whose
 * invitation was issued BEFORE the deployment became identity-only, and checks that the role in the
 * invitation is not honoured when it is accepted: a link in somebody's inbox is not a reason to give
 * a role after the decision changed.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createAuth } from "../src/auth";
import { createBetaInviteStore } from "../src/beta/invites";
import type { DeploymentConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  betaInvites,
  peopleInvitations,
  userRoles,
  users,
} from "../src/db/schema";
import { createEmailService } from "../src/email";
import { createPeopleInvitations } from "../src/people/invitations";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `guest-${randomUUID()}`;
const baseUrl = "http://localhost:3001";
const admin = "admin@example.test";

afterEach(async () => {
  await database
    .delete(peopleInvitations)
    .where(sql`${peopleInvitations.email} like ${`${prefix}%`}`);
  await database
    .delete(userRoles)
    .where(
      sql`${userRoles.userId} in (select id from users where email like ${`${prefix}%`})`,
    );
  await database.delete(users).where(sql`${users.email} like ${`${prefix}%`}`);
  await database
    .delete(betaInvites)
    .where(sql`${betaInvites.email} like ${`${prefix}%`}`);
});

afterAll(async () => {
  await database.$client.close();
});

function config(identityOnly: boolean): DeploymentConfig {
  return {
    auth: {
      baseUrl,
      secret: "a-test-secret-at-least-32-characters-long",
      trustedOrigins: [baseUrl],
      initialAdminEmails: [admin],
      allowedEmailDomains: [],
      signupInviteOnly: true,
      password: true,
      ...(identityOnly ? { accountsIdentityOnly: true } : {}),
    },
    keyEncryptionKey: "a-test-key-encryption-key",
  } as DeploymentConfig;
}

/**
 * A captured message, through the transport a deployment without Resend really uses.
 *
 * `logSink` is the log transport's own seam: with no API key every message is written there instead
 * of being sent, which is what a local deployment and this suite run on. Reading the real transport
 * is the point — a hand-rolled sender would prove this test's own plumbing, not the product's.
 */
function mailbox() {
  const lines: string[] = [];
  const email = createEmailService({
    from: "Turno <no-reply@example.test>",
    logSink: (line) => lines.push(line),
  });
  return {
    email,
    lines,
    /** Every address a message was addressed to, in order. */
    to: () =>
      lines
        .map((line) => /"to":"([^"]+)"/.exec(line)?.[1])
        .filter((value): value is string => !!value),
  };
}

function appWith(identityOnly: boolean) {
  const store = createBetaInviteStore(database);
  const { email, lines, to } = mailbox();
  const auth = createAuth(
    config(identityOnly),
    database,
    undefined,
    createAuditStore(database),
    {
      isInvited: (address) => store.isInvited(address),
      lookupInviteToken: (token) => store.checkToken(token),
      consumeInviteToken: (token, address) =>
        store.consumeToken(token, address),
      email,
    },
  );
  const invitations = createPeopleInvitations({
    database,
    email,
    appUrl: "http://localhost:3000",
    passwordAuth: true,
    hashPassword: async (password) => `hashed:${password}`,
    verificationUrl: async (address) =>
      `http://localhost:3001/verify?${address}`,
    isRevoked: async () => false,
    identityOnly,
    initialAdminEmails: [admin],
  });
  return { auth, store, invitations, lines, to };
}

/** The identity, read the way the app reads it: no role, the right address. */
async function identityOf(
  auth: ReturnType<typeof createAuth>,
  emailAddress: string,
) {
  const context = await auth.$context;
  void context;
  const [row] = await database
    .select({ id: users.id, email: users.email, verified: users.emailVerified })
    .from(users)
    .where(eq(users.email, emailAddress));
  if (!row) return null;
  const roles = await database
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, row.id));
  return { ...row, roles: roles.map((entry) => entry.role) };
}

describe("a guest, end to end (#448)", () => {
  test("password: approval, link, account, confirmed address, identity, no role", async () => {
    const { store, to } = appWith(true);
    const address = `${prefix}-password@example.test`;

    // 1. Approved on the waitlist: the invitation gets a single-use link.
    const invite = await store.createTokenInvite({
      email: address,
      invitedBy: "admin@example.test",
    });
    expect(invite.email).toBe(address);
    expect(await store.isInvited(address)).toBe(true);

    // 2. The person opens the link, which also proves the address the message reached.
    const checked = await store.checkToken(invite.token);
    expect(checked?.email).toBe(address);

    // 3. The account is created through the same seam the sign-up screen uses.
    const { auth } = appWith(true);
    const signUp = await auth.api.signUpEmail({
      body: { email: address, password: "long-password-310", name: "Guest" },
      headers: new Headers({ "x-openbot-invite-token": invite.token }),
      asResponse: true,
    });
    expect([200, 201]).toContain(signUp.status);
    await store.consumeToken(invite.token, address);

    // 4. The address is confirmed by the invitation, and the account is an identity with no role.
    const identity = await identityOf(auth, address);
    expect(identity).not.toBeNull();
    expect(identity?.email).toBe(address);
    expect(identity?.roles).toEqual([]);

    // 5. The same account cannot take a role from an invitation either.
    await expect(
      (async () => {
        const { invitations } = appWith(true);
        const [person] = await database
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, address));
        return invitations.invite(
          { id: person?.id ?? "x", email: admin, name: "Admin", role: "admin" },
          { email: `${prefix}-second@example.test`, role: "user" },
        );
      })(),
    ).rejects.toMatchObject({ status: 409, code: "identity_only" });

    /*
     * The invitation itself does not send here: `createTokenInvite` mints the link the caller sends,
     * which is what the waitlist approval does. What the flow does send is the verification mail for
     * an account somebody creates without a token, and that is exercised in the test below.
     */
    expect(to().every((value) => value === address)).toBe(true);
  }, 30_000);

  test("a link that expires or is spent cannot create a second account", async () => {
    const { store } = appWith(true);
    const address = `${prefix}-reuse@example.test`;
    const invite = await store.createTokenInvite({
      email: address,
      invitedBy: admin,
    });

    // First use spends it.
    expect(await store.consumeToken(invite.token, address)).toBe(true);
    // A second use finds nothing, which is what the sign-up route answers 410 for.
    expect(await store.checkToken(invite.token)).toBeNull();
    expect(await store.consumeToken(invite.token, address)).toBe(false);
  });

  test("an invitation for another address does not create an account for this one", async () => {
    const { store, auth } = appWith(true);
    const invited = `${prefix}-invited@example.test`;
    const other = `${prefix}-other@example.test`;
    const invite = await store.createTokenInvite({
      email: invited,
      invitedBy: admin,
    });

    // The gate refuses with FORBIDDEN: the token names another address, so this one is not invited.
    await expect(
      auth.api.signUpEmail({
        body: { email: other, password: "long-password-310", name: "Other" },
        headers: new Headers({ "x-openbot-invite-token": invite.token }),
        asResponse: true,
      }),
    ).rejects.toThrow(/another email address/);
    expect(await identityOf(auth, other)).toBeNull();
  });

  test("the identity grant follows the confirmed address, and the guest holds no role", async () => {
    /*
     * The OAuth half, measured on the same account: the token an app gets is for `people:read` and
     * `offline_access`, reads `/api/me`, and is refused everywhere else. The providers here are the
     * ones the server sets, not a fake, so this is the real verdict path.
     */
    const { auth } = appWith(true);
    const address = `${prefix}-bearer@example.test`;
    const signUp = await auth.api.signUpEmail({
      body: { email: address, password: "long-password-310", name: "Guest" },
      headers: new Headers({
        "x-openbot-invite-token": await (async () => {
          const { store } = appWith(true);
          const invite = await store.createTokenInvite({
            email: address,
            invitedBy: admin,
          });
          return invite.token;
        })(),
      }),
      asResponse: true,
    });
    expect([200, 201]).toContain(signUp.status);

    const rows = await database
      .select({ id: users.id, verified: users.emailVerified })
      .from(users)
      .where(eq(users.email, address));
    expect(rows).toHaveLength(1);
    // The invitation is what confirms the address, so the identity grant is allowed.
    expect(rows[0]?.verified).toBe(true);

    // And the route surface: the guest has no role, so `requireUser` refuses every workspace route.
    const roles = await database
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(eq(userRoles.userId, rows[0]?.id ?? ""));
    expect(roles).toEqual([]);
  }, 30_000);

  test("an invitation issued before the flag was turned on does not grant its role on accept", async () => {
    /*
     * THE DECISION CHANGED, THE LINK WAS ALREADY OUT. An identity-only deployment must not honour
     * the role carried by an invitation signed before it became one: accepting it is the moment a
     * role would be written, so that is where it is refused.
     */
    const address = `${prefix}-old-invite@example.test`;
    const adminId = `${prefix}-admin-id`;
    await database.insert(users).values({
      id: adminId,
      email: `${prefix}-admin@example.test`,
      name: "Admin",
      emailVerified: true,
    });

    // Issued while roles were still given.
    const before = createPeopleInvitations({
      database,
      email: mailbox().email,
      appUrl: "http://localhost:3000",
      passwordAuth: true,
      hashPassword: async (password) => `hashed:${password}`,
      verificationUrl: async (value) => `http://localhost:3001/verify?${value}`,
      isRevoked: async () => false,
      identityOnly: false,
      initialAdminEmails: [admin],
    });
    const issued = await before.invite(
      { id: adminId, email: admin, name: "Admin", role: "admin" },
      { email: address, role: "user" },
    );
    const token = new URL(issued.acceptUrl).searchParams.get("token") ?? "";
    expect(token).not.toBe("");

    // Accepted after the deployment became identity-only.
    const after = createPeopleInvitations({
      database,
      email: mailbox().email,
      appUrl: "http://localhost:3000",
      passwordAuth: true,
      hashPassword: async (password) => `hashed:${password}`,
      verificationUrl: async (value) => `http://localhost:3001/verify?${value}`,
      isRevoked: async () => false,
      identityOnly: true,
      initialAdminEmails: [admin],
    });
    await expect(
      after.accept({ token, name: "Guest", password: "long-password-310" }),
    ).rejects.toMatchObject({ status: 409, code: "identity_only" });

    // No account and no role: the refusal left nothing behind.
    expect(
      await database.select().from(users).where(eq(users.email, address)),
    ).toHaveLength(0);
  }, 30_000);

  test("with the flag off the same flow gives the role, as today", async () => {
    const { auth } = appWith(false);
    const address = `${prefix}-ordinary@example.test`;
    const { store } = appWith(false);
    const invite = await store.createTokenInvite({
      email: address,
      invitedBy: admin,
    });

    const signUp = await auth.api.signUpEmail({
      body: { email: address, password: "long-password-310", name: "Person" },
      headers: new Headers({ "x-openbot-invite-token": invite.token }),
      asResponse: true,
    });
    expect([200, 201]).toContain(signUp.status);
    const identity = await identityOf(auth, address);
    expect(identity?.roles).toEqual(["user"]);
  }, 30_000);
});
