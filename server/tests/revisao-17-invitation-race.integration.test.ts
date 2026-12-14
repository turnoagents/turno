/**
 * Sentinel review of #17 (task 29): cancel an open invitation against a real PostgreSQL.
 *
 * The delivery's own test uses a fake store and cannot see the race between accepting and
 * cancelling. These tests use the real transaction.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import {
  accounts,
  peopleInvitations,
  userRoles,
  users,
} from "../src/db/schema";
import { createEmailService } from "../src/email";
import {
  createPeopleInvitations,
  InvitationError,
  type InvitationActor,
} from "../src/people/invitations";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `sentinel17-${randomUUID()}`;
const actor: InvitationActor = {
  id: `admin-${prefix}`,
  email: `${prefix}-admin@example.test`,
  name: "Admin",
  role: "admin",
};

beforeEach(async () => {
  await database
    .insert(users)
    .values({ id: actor.id, email: actor.email, name: "Admin" })
    .onConflictDoNothing();
});

afterEach(async () => {
  await database
    .delete(peopleInvitations)
    .where(sql`${peopleInvitations.email} like ${`${prefix}%`}`);
  const ids = (
    await database
      .select({ id: users.id })
      .from(users)
      .where(sql`${users.email} like ${`${prefix}%`}`)
  ).map((row) => row.id);
  if (ids.length > 0) {
    await database.delete(accounts).where(inArray(accounts.accountId, ids));
    await database.delete(userRoles).where(inArray(userRoles.userId, ids));
    await database.delete(users).where(inArray(users.id, ids));
  }
});

afterAll(async () => {
  await database.$client.close();
});

function invitationsWith(hashPassword: (password: string) => Promise<string>) {
  const email = createEmailService({
    from: "Turno <no-reply@example.test>",
    logSink: () => undefined,
  });
  return createPeopleInvitations({
    database,
    email,
    appUrl: "http://localhost:3000",
    passwordAuth: true,
    hashPassword,
    verificationUrl: async (address) =>
      `http://localhost:3001/verify?${address}`,
    isRevoked: async () => false,
    identityOnly: false,
    initialAdminEmails: ["admin@example.test"],
  });
}

async function inviteOne(
  invitations: ReturnType<typeof invitationsWith>,
  label: string,
) {
  const invited = await invitations.invite(actor, {
    email: `${prefix}-${label}@example.test`,
    role: "user",
  });
  const token = new URL(invited.acceptUrl).searchParams.get("token");
  if (!token) throw new Error("invitation has no token");
  return { invited, token };
}

describe("#17 real-database attacks", () => {
  test("an invite cancelled while it is being accepted must not create the account", async () => {
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const invitations = invitationsWith(async (password) => {
      enter();
      await gate;
      return `hashed:${password}`;
    });
    const { invited, token } = await inviteOne(invitations, "race");

    const accepting = invitations.accept({
      token,
      name: "Race",
      password: "strong-password-123",
    });
    await entered; // the accept transaction has read the invitation and is about to commit

    const cancelled = await invitations.cancel(actor, invited.id);
    expect(cancelled.cancelled).toBe(true);
    release();

    let accepted = false;
    try {
      await accepting;
      accepted = true;
    } catch {
      // Refused is the correct answer: the administrator cancelled first.
    }
    expect(accepted).toBe(false);

    const [person] = await database
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${`${prefix}-race@example.test`}`);
    expect(person).toBeUndefined();
  });

  test("a cancelled link stops working and a second cancel is 404", async () => {
    const invitations = invitationsWith(
      async (password) => `hashed:${password}`,
    );
    const { invited, token } = await inviteOne(invitations, "dead");

    expect(await invitations.peek(token)).not.toBeNull();
    await invitations.cancel(actor, invited.id);
    expect(await invitations.peek(token)).toBeNull();
    await expect(
      invitations.accept({ token, password: "strong-password-123" }),
    ).rejects.toBeInstanceOf(InvitationError);
    await expect(invitations.cancel(actor, invited.id)).rejects.toBeInstanceOf(
      InvitationError,
    );
  });

  test("an invitation that was already accepted cannot be cancelled (404)", async () => {
    const invitations = invitationsWith(
      async (password) => `hashed:${password}`,
    );
    const { invited, token } = await inviteOne(invitations, "accepted");
    await invitations.accept({ token, password: "strong-password-123" });
    await expect(invitations.cancel(actor, invited.id)).rejects.toBeInstanceOf(
      InvitationError,
    );
  });
});

describe("#17 extra attacks", () => {
  test("two concurrent accepts create exactly one account", async () => {
    const invitations = invitationsWith(
      async (password) => `hashed:${password}`,
    );
    const { token } = await inviteOne(invitations, "double");
    const results = await Promise.allSettled([
      invitations.accept({ token, password: "strong-password-123" }),
      invitations.accept({ token, password: "strong-password-123" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rows = await database
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${`${prefix}-double@example.test`}`);
    expect(rows).toHaveLength(1);
  });

  test("listOpen hides accepted and cancelled invitations", async () => {
    const invitations = invitationsWith(
      async (password) => `hashed:${password}`,
    );
    const accepted = await inviteOne(invitations, "list-accepted");
    const cancelled = await inviteOne(invitations, "list-cancelled");
    const open = await inviteOne(invitations, "list-open");
    await invitations.accept({
      token: accepted.token,
      password: "strong-password-123",
    });
    await invitations.cancel(actor, cancelled.invited.id);
    const emails = (await invitations.listOpen()).map((row) => row.email);
    expect(emails).toContain(open.invited.email);
    expect(emails).not.toContain(accepted.invited.email);
    expect(emails).not.toContain(cancelled.invited.email);
  });
});
