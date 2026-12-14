import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createAgentTeamStore } from "../src/agents/teams";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  routines,
  users,
} from "../src/db/schema";
import { createRoutineStore } from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * THE ROUTINE AND ITS AUDIT ROW ARE ONE WRITE.
 *
 * Atlas found the delegated create writing the routine in a transaction and the audit row after it,
 * with nothing proving the pair. A failure in between would leave a routine nobody could attribute,
 * which is exactly what the audit is for. The write moved inside the transaction; these two tests
 * are what keep it there.
 *
 * THE FAILURE IS INJECTED AT THE DATABASE HANDLE, not through the store's options: the audit write
 * that has to be atomic is the one bound to the transaction, so a throwing object passed in would
 * never be the one that write goes through, and the test would prove nothing. This is the same
 * arrangement as `arcade-completion-transaction.integration.test.ts`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suffix = randomUUID();
const owner = `audit-owner-${suffix}`;
const leader = `audit-leader-${suffix}`;
const member = `audit-member-${suffix}`;
const profiles = createAgentProfileStore(database);
const store = createAgentTeamStore(database, profiles);
const channels = createChannelStore(
  database,
  profiles,
  createThreadIdentity("routine-audit-atomic"),
);

/**
 * The people and Bots every test below runs against, created once.
 *
 * A delegated create refuses without a real conversation the owner and the member share, so the
 * direct channel is made here rather than faked: the route under test resolves it itself.
 */
let channelId = "";

async function seed(): Promise<void> {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test`, name: owner });
  for (const [id, agentOwner] of [
    [leader, owner],
    [member, owner],
  ] as const) {
    await database
      .insert(agents)
      .values({ id, name: id, type: "remote_ag_ui", configuration: {} });
    await database.insert(agentProfiles).values({
      agentId: id,
      ownerUserId: agentOwner,
      title: "",
      roleDescription: "",
      avatarSeed: id,
      visibility: "private",
    });
  }
  const team = await store.create(owner, {
    name: "Audit team",
    leaderBotId: leader,
    memberBotIds: [member],
  });
  if (!team) throw new Error("team missing");
  channelId = (await channels.direct({ id: owner, role: "user" }, member)).id;
}

const seedOnce = seed();

/** The same database, with `audit_events` inserts refused inside a transaction. */
function auditThatFails(on: typeof database): typeof database {
  return new Proxy(on, {
    get(target, property, receiver) {
      if (property !== "transaction") {
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (work: (tx: unknown) => Promise<unknown>) =>
        target.transaction((transaction) =>
          work(
            new Proxy(transaction, {
              get(txTarget, txProperty, txReceiver) {
                if (txProperty === "insert") {
                  return (table: unknown) => {
                    if (table === auditEvents)
                      throw new Error("injected audit failure");
                    return txTarget.insert(table as never);
                  };
                }
                const value = Reflect.get(txTarget, txProperty, txReceiver);
                return typeof value === "function"
                  ? value.bind(txTarget)
                  : value;
              },
            }),
          ),
        );
    },
  }) as typeof database;
}

/** The same database, with the `routines` insert refused inside a transaction. */
function routinesInsertThatFails(on: typeof database): typeof database {
  return new Proxy(on, {
    get(target, property, receiver) {
      if (property !== "transaction") {
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (work: (tx: unknown) => Promise<unknown>) =>
        target.transaction((transaction) =>
          work(
            new Proxy(transaction, {
              get(txTarget, txProperty, txReceiver) {
                if (txProperty === "insert") {
                  return (table: unknown) => {
                    if (table === routines)
                      throw new Error("injected routine failure");
                    return txTarget.insert(table as never);
                  };
                }
                const value = Reflect.get(txTarget, txProperty, txReceiver);
                return typeof value === "function"
                  ? value.bind(txTarget)
                  : value;
              },
            }),
          ),
        );
    },
  }) as typeof database;
}

const input = () => ({
  ownerUserId: owner,
  agentId: member,
  delegatedByBotId: leader,
  channelId,
  instruction: `Audit ${suffix}`,
  cron: "0 9 * * *",
  timezone: "UTC",
});

async function routinesOf(): Promise<
  Array<{ id: string; createdByAgentId: string | null }>
> {
  return await database
    .select({
      id: routines.id,
      createdByAgentId: routines.createdByAgentId,
    })
    .from(routines)
    .where(eq(routines.ownerUserId, owner));
}

async function auditOf(routineId: string) {
  return await database
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.targetId, routineId));
}

test("a delegated create that the audit cannot record leaves NO routine", async () => {
  await seedOnce;
  const broken = createRoutineStore(auditThatFails(database));
  await expect(broken.create(input())).rejects.toThrow(
    "injected audit failure",
  );
  // Both tables, because "it threw" is not evidence that nothing was written.
  expect(await routinesOf()).toHaveLength(0);
});

test("a create whose routine row fails leaves NO audit row", async () => {
  await seedOnce;
  const broken = createRoutineStore(routinesInsertThatFails(database));
  await expect(broken.create(input())).rejects.toThrow(
    "injected routine failure",
  );
  const orphanAudit = await database
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.actorUserId, owner));
  expect(orphanAudit).toHaveLength(0);
});

test("the pair is written together when nothing fails", async () => {
  await seedOnce;
  const created = await createRoutineStore(database).create(input());
  const trail = await auditOf(created.id);
  expect(trail).toHaveLength(1);
  expect(trail[0]?.eventType).toBe("routine.created");
  expect(trail[0]?.initiatorId).toBe(leader);
  await database.delete(routines).where(eq(routines.id, created.id));
});

afterAll(async () => {
  await database.delete(routines).where(eq(routines.ownerUserId, owner));
  /*
   * NO DELETE OF `audit_events`: the trail is append-only by a database trigger, on purpose, and a
   * test that could remove a row would be testing a table this deployment does not have. The rows
   * stay in the disposable test database, which is what "disposable" is for.
   */
  await database.delete(agents).where(inArray(agents.id, [leader, member]));
  await database.delete(users).where(inArray(users.id, [owner]));
  await database.$client.close();
});
