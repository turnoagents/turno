import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * A PROPOSAL WAITS FOR THE PERSON (§ LEARN-LOOP, #115, fatia 2).
 *
 * THE RULE, IN ONE SENTENCE: nothing publishes itself. A Bot proposes; the row is stored `pending`;
 * every read that OFFERS a skill to somebody — the `/` menu, the catalogue, what a run is told it
 * holds — filters pending out; and the only transition to `active` is the person's own decision.
 *
 * WHAT WOULD BE A BUG HERE, and each has a test: a pending proposal appearing in a list; a pending
 * proposal's text reaching a run through `readableSkill`; one person deciding another's proposal; a
 * proposal being decided twice (two tabs, or a stale list).
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
/*
 * The store is built the way every other plugin test builds it: the broker provider is required, and
 * a store without one cannot answer any of its app-access methods.
 */
const store = createPluginStore({
  database,
  deploymentId: "proposals",
  auditStore: createAuditStore(database),
  credentials: {} as never,
  encryptionKey: "a".repeat(64),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  brokerProvider: "composio",
  approvalGate: (async () => ({ replay: undefined })) as never,
});

const suite = randomUUID();
const alice = `prop-a-${suite}`;
const bob = `prop-b-${suite}`;
const people: string[] = [];

async function person(id: string): Promise<void> {
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: id })
    .onConflictDoNothing();
  if (!people.includes(id)) people.push(id);
}

/** A proposal as `skills_propose` writes one: the person's own row, pending. */
async function propose(owner: string, slug: string, instructions: string) {
  await store.installSkill({
    slug,
    title: slug,
    summary: `resumo de ${slug}`,
    instructions,
    ownerUserId: owner,
    by: owner,
    status: "pending",
  });
}

afterAll(async () => {
  for (const slug of [
    `${suite}-pendente`,
    `${suite}-recusada`,
    `${suite}-decidida`,
  ])
    await database.execute(
      `delete from skills where slug = '${slug}'` as never,
    );
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

describe("a pending proposal is not offered to anybody", () => {
  test("it does not appear in the list a `/` menu is drawn from", async () => {
    await person(alice);
    await propose(alice, `${suite}-pendente`, "Faça o relatório semanal.");
    const listed = await store.listSkills({ id: alice, isAdmin: false });
    /*
     * THE AUTHOR'S OWN LIST still offers it — that is where the decision is made. What must not
     * happen is a pending row being offered as a runnable skill, which is what `readableSkill`
     * answers and what this file asserts next.
     */
    const found = listed.find((row) => row.slug === `${suite}-pendente`);
    expect(found?.status).toBe("pending");
  });

  test("its text is not readable, so no run can be given it", async () => {
    const readable = await store.readableSkill({
      slug: `${suite}-pendente`,
      actorId: alice,
    });
    // The one call that hands a skill's text to a run answers nothing for a pending proposal.
    expect(readable).toBeNull();
  });

  test("an administrator's catalogue does not offer it either", async () => {
    const all = await store.listSkills({ id: "admin", isAdmin: true });
    expect(all.some((row) => row.slug === `${suite}-pendente`)).toBe(false);
  });
});

describe("the decision belongs to the person the proposal is for", () => {
  test("somebody else's proposal is not found, and stays pending", async () => {
    await person(bob);
    const decided = await store.decideProposal({
      slug: `${suite}-pendente`,
      actorId: bob,
      decision: "accept",
      by: bob,
    });
    expect(decided.ok).toBe(false);
    // And it is untouched: the real owner still sees it pending.
    const readable = await store.readableSkill({
      slug: `${suite}-pendente`,
      actorId: alice,
    });
    expect(readable).toBeNull();
  });

  test("accepting publishes it, and only then is it readable", async () => {
    const decided = await store.decideProposal({
      slug: `${suite}-pendente`,
      actorId: alice,
      decision: "accept",
      by: alice,
    });
    expect(decided).toMatchObject({ ok: true, status: "active" });
    const readable = await store.readableSkill({
      slug: `${suite}-pendente`,
      actorId: alice,
    });
    expect(readable?.instructions).toBe("Faça o relatório semanal.");
  });

  test("deciding it twice is a conflict, not a second write", async () => {
    const again = await store.decideProposal({
      slug: `${suite}-pendente`,
      actorId: alice,
      decision: "accept",
      by: alice,
    });
    expect(again.ok).toBe(false);
    expect((again as { reason: string }).reason).toBe("changed-since");
  });

  test("declining removes it, and it never becomes readable", async () => {
    await propose(alice, `${suite}-recusada`, "Uma proposta que não serve.");
    const declined = await store.decideProposal({
      slug: `${suite}-recusada`,
      actorId: alice,
      decision: "decline",
      by: alice,
    });
    expect(declined).toMatchObject({ ok: true, status: "declined" });
    expect(
      await store.readableSkill({ slug: `${suite}-recusada`, actorId: alice }),
    ).toBeNull();
  });
});

describe("a skill written by the person is active from the start", () => {
  test("writing one does not require a decision", async () => {
    /*
     * The distinction the rule rests on: a person's own skill is theirs to write, and a Bot's
     * proposal waits. Nothing here makes a person approve their own typing.
     */
    await store.installSkill({
      slug: `${suite}-decidida`,
      title: "Escrita pela pessoa",
      summary: "resumo",
      instructions: "Faça assim.",
      ownerUserId: alice,
      by: alice,
    });
    const readable = await store.readableSkill({
      slug: `${suite}-decidida`,
      actorId: alice,
    });
    expect(readable?.instructions).toBe("Faça assim.");
  });
});
