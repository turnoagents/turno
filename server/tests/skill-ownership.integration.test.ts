import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import type { ActionPolicy } from "../src/computer/policy";
import { createDatabase } from "../src/db/client";
import { agentProfiles, agents, skills, users } from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { grantedSkills } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Whose skill is whose, and which Bots a person may put one on.
 *
 * Any user may write a skill because a skill is an instruction rather than a capability: it can only
 * ask for tools the Bot already holds, and every one of those calls is still decided and audited.
 * The security property is scoping: a skill is visible to its author and reaches only Bots that
 * author owns.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: { readSecret: async () => null },
  encryptionKey: "x".repeat(44),
  policy: () => policy,
});

const suite = randomUUID().slice(0, 8);
const alice = `user_alice_${suite}`;
const bob = `user_bob_${suite}`;
const aliceBot = `agent_alice_${suite}`;
const sharedBot = `agent_shared_${suite}`;
const aliceSkill = `alice-skill-${suite}`;
const bobSkill = `bob-skill-${suite}`;
const deploymentSkill = `deployment-skill-${suite}`;

beforeAll(async () => {
  for (const [id, email] of [
    [alice, `alice-${suite}@example.test`],
    [bob, `bob-${suite}@example.test`],
  ]) {
    await database
      .insert(users)
      .values({ id: id as string, email: email as string, name: id as string })
      .onConflictDoNothing();
  }
  for (const [id, owner] of [
    [aliceBot, alice],
    // Unowned Bots are deployment-published Bots visible to every user.
    [sharedBot, null],
  ] as const) {
    await database
      .insert(agents)
      .values({ id, name: id, type: "remote_ag_ui", configuration: {} })
      .onConflictDoNothing();
    await database
      .insert(agentProfiles)
      .values({
        agentId: id,
        ownerUserId: owner,
        title: id,
        roleDescription: "For a test.",
        avatarSeed: id,
        visibility: "private",
      })
      .onConflictDoNothing();
  }

  const write = (slug: string, ownerUserId: string | null) =>
    store.installSkill({
      slug,
      title: slug,
      summary: "",
      instructions: "Do the thing.",
      ownerUserId,
      by: `${ownerUserId ?? "an administrator"}`,
    });
  await write(aliceSkill, alice);
  await write(bobSkill, bob);
  await write(deploymentSkill, null);
});

afterAll(async () => {
  await database
    .delete(skills)
    .where(
      inArray(skills.slug, [
        aliceSkill,
        bobSkill,
        deploymentSkill,
        `written-${suite}`,
        `catalogue-${suite}`,
      ]),
    );
  await database
    .delete(agents)
    .where(inArray(agents.id, [aliceBot, sharedBot]));
  await database.delete(users).where(inArray(users.id, [alice, bob]));
});

describe("what a person sees", () => {
  test("their own skills and the deployment's, and nobody else's", async () => {
    const slugs = (await store.listSkills({ id: alice, isAdmin: false })).map(
      (skill) => skill.slug,
    );

    expect(slugs).toContain(aliceSkill);
    expect(slugs).toContain(deploymentSkill);
    // The property the whole design rests on: one person's skill is not another person's business.
    expect(slugs).not.toContain(bobSkill);
  });

  test("an administrator sees another person's private skill as a row without its text", async () => {
    const listed = await store.listSkills({ id: alice, isAdmin: true });
    const slugs = listed.map((skill) => skill.slug);

    // The row is listed: its name, command and Bots are what an administrator governs.
    expect(slugs).toContain(aliceSkill);
    expect(slugs).toContain(bobSkill);
    expect(slugs).toContain(deploymentSkill);

    /*
     * The text is not. This is the decision (`SCRUM`, CEO 14/11, the same principle as the key
     * cards): an administrator does not read another person's private skill. Reverting the filter in
     * `listSkills` makes this line fail with "Do the thing." where "" is expected.
     */
    const bobs = listed.find((skill) => skill.slug === bobSkill);
    expect(bobs?.readable).toBe(false);
    expect(bobs?.instructions).toBe("");
    expect(bobs?.ownerName).toBe(bob);

    // Their own and the deployment's stay whole.
    expect(listed.find((skill) => skill.slug === aliceSkill)?.readable).toBe(
      true,
    );
    expect(
      listed.find((skill) => skill.slug === deploymentSkill)?.instructions,
    ).toBe("Do the thing.");
  });

  test("the author reads their own skill's text", async () => {
    const listed = await store.listSkills({ id: bob, isAdmin: false });
    const mine = listed.find((skill) => skill.slug === bobSkill);

    expect(mine?.readable).toBe(true);
    expect(mine?.instructions).toBe("Do the thing.");
  });

  test("the body is read through one door, which refuses another person's skill", async () => {
    expect(
      await store.readableSkill({ slug: bobSkill, actorId: bob }),
    ).toMatchObject({ instructions: "Do the thing." });
    // Undefined for the administrator, and for a name nobody has: neither is a body.
    expect(
      await store.readableSkill({ slug: bobSkill, actorId: alice }),
    ).toBeNull();
    expect(
      await store.readableSkill({ slug: `nothing-${suite}`, actorId: alice }),
    ).toBeNull();
  });
});

describe("who owns what", () => {
  test("a skill written by a person belongs to that person", async () => {
    expect(await store.skillOwner(aliceSkill)).toBe(alice);
  });

  test("a skill written for the deployment belongs to nobody", async () => {
    expect(await store.skillOwner(deploymentSkill)).toBeNull();
  });

  test("a skill nobody wrote is absent rather than unowned", async () => {
    // Told apart from the line above, because "no such skill" and "the deployment's" are different
    // answers and a route that confuses them would let anybody edit a name nobody has taken.
    expect(await store.skillOwner(`nothing-${suite}`)).toBeUndefined();
  });

  test("a Bot somebody made belongs to them, and a published one to nobody", async () => {
    expect(await store.agentOwner(aliceBot)).toBe(alice);
    expect(await store.agentOwner(sharedBot)).toBeNull();
    expect(await store.agentOwner(`nothing_${suite}`)).toBeUndefined();
  });
});

describe("editing keeps ownership", () => {
  test("saving a skill again does not change whose it is", async () => {
    await store.installSkill({
      slug: aliceSkill,
      title: "Edited",
      summary: "",
      instructions: "Do the thing differently.",
      // What a route would send for somebody else. The insert must not honour it: whose a skill is
      // cannot be changed by re-saving it, or taking one would be a matter of typing the name.
      ownerUserId: bob,
      by: bob,
    });

    expect(await store.skillOwner(aliceSkill)).toBe(alice);
  });

  /*
   * A SHIPPED SKILL SOMEBODY EDITED IS NO LONGER THE CATALOGUE'S. `origin = 'catalogue'` is what the
   * package seed overwrites at every boot, so a re-save that left it standing handed the edit to the
   * next boot to throw away. Seeded the way `tenant-package.ts` seeds it, then saved the way the
   * route saves it — which names no origin.
   */
  test("saving over a catalogue skill makes it the deployment's own", async () => {
    const slug = `catalogue-${suite}`;
    await database.insert(skills).values({
      id: slug,
      slug,
      ownerUserId: null,
      title: "Shipped",
      summary: "",
      instructions: "As shipped.",
      origin: "catalogue",
      installedBy: null,
    });

    await store.installSkill({
      slug,
      title: "Edited here",
      summary: "",
      instructions: "As an administrator rewrote it.",
      ownerUserId: null,
      by: "admin@example.test",
    });

    const [row] = await database
      .select({ origin: skills.origin, installedBy: skills.installedBy })
      .from(skills)
      .where(inArray(skills.slug, [slug]));
    expect(row?.origin).toBe("yours");
    // Who first installed it is a first-write fact, and a re-save does not rewrite it.
    expect(row?.installedBy).toBeNull();
  });
});

/**
 * The rules as the HTTP surface enforces them, driven as a non-administrator.
 *
 * Driven here rather than through the running app because the shipped development default treats
 * every request as one local administrator, so every one of these checks short-circuits on a laptop
 * and a hole would stay hidden until a real identity provider is wired up.
 */
function routesAs(actor: {
  id: string;
  email: string;
  role: "admin" | "user";
}) {
  return createPluginRoutes(
    store as never,
    async (context, next) => {
      context.set("actor", actor as never);
      await next();
    },
    // These cover who may GRANT a skill, which is a separate question from who may act as the Bot it
    // is granted to. That one is `bot-access.test.ts`.
    async () => true,
  );
}

const asAlice = () =>
  routesAs({ id: alice, email: "alice@example.test", role: "user" });

const grantBody = (ref: string, agentId: string) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ kind: "skill", ref, agentId }),
});

describe("admin access to another person's skill", () => {
  /*
   * THE DECISION IS ABOUT READING, AND ONLY ABOUT READING (`SCRUM`, CEO 14/11). An administrator
   * governs what Bots are told, so the row, its command and which Bots carry it stay visible and an
   * administrator still edits and places skills as before. What changes is the TEXT: it is its
   * author's, and never travels to an administrator.
   */
  test("sees the row without its text, over HTTP as in the store", async () => {
    const admin = routesAs({
      id: alice,
      email: "admin@example.test",
      role: "admin",
    });
    const listed = await (await admin.request("/")).json();

    const row = listed.skills.find(
      (skill: { slug: string }) => skill.slug === bobSkill,
    );
    expect(row).toBeDefined();
    expect(row.instructions).toBe("");
    expect(row.readable).toBe(false);
    /*
     * THE ROUTE THAT CARRIES SKILL TEXT TO A BOT. An administrator's Bot list must not include a
     * skill whose text this person cannot read: reverting the `readable` filter in `/for/:agentId`
     * returns bob's skill here and fails.
     */
    await store.grant("skill", bobSkill, sharedBot, "test");
    const held = await (await admin.request(`/for/${sharedBot}`)).json();
    expect(
      held.skills.map((skill: { slug: string }) => skill.slug),
    ).not.toContain(bobSkill);
    const runtime = await grantedSkills({
      store,
      botId: sharedBot,
      actorId: alice,
    });
    expect(runtime.map((skill) => skill.slug)).not.toContain(bobSkill);
    const ownerRuntime = await grantedSkills({
      store,
      botId: sharedBot,
      actorId: bob,
    });
    expect(ownerRuntime.map((skill) => skill.slug)).toContain(bobSkill);
    await store.revoke("skill", bobSkill, sharedBot, "test");
    expect(
      (await store.listSkills({ id: bob, isAdmin: false })).find(
        (skill) => skill.slug === bobSkill,
      )?.instructions,
    ).toBe("Do the thing.");
  });
});

describe("what a person may do over HTTP", () => {
  test("writes their own skill", async () => {
    const response = await asAlice().request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: `written-${suite}`,
        title: "Written",
        instructions: "Do it.",
      }),
    });

    expect(response.status).toBe(200);
    expect(await store.skillOwner(`written-${suite}`)).toBe(alice);
  });

  test("cannot write one for the whole deployment", async () => {
    const response = await asAlice().request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: `global-${suite}`,
        title: "Global",
        instructions: "Do it.",
        global: true,
      }),
    });

    expect(response.status).toBe(403);
    expect(await store.skillOwner(`global-${suite}`)).toBeUndefined();
  });

  test("cannot edit or delete somebody else's", async () => {
    const edit = await asAlice().request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: bobSkill,
        title: "Taken",
        instructions: "Mine now.",
      }),
    });
    const remove = await asAlice().request(`/skills/${bobSkill}`, {
      method: "DELETE",
    });

    expect(edit.status).toBe(403);
    expect(remove.status).toBe(403);
    expect(await store.skillOwner(bobSkill)).toBe(bob);
  });

  test("cannot edit the deployment's, which is an administrator's to keep", async () => {
    const response = await asAlice().request(`/skills/${deploymentSkill}`, {
      method: "DELETE",
    });

    expect(response.status).toBe(403);
    expect(await store.skillOwner(deploymentSkill)).toBeNull();
  });

  test("puts their own skill on a Bot they own", async () => {
    const response = await asAlice().request(
      "/grants",
      grantBody(aliceSkill, aliceBot),
    );

    expect(response.status).toBe(200);
    const repeated = await asAlice().request(
      "/grants",
      grantBody(aliceSkill, aliceBot),
    );
    expect(repeated.status).toBe(200);
    const held = await store.listForAgent(aliceBot);
    expect(
      held.skills.filter((skill) => skill.slug === aliceSkill),
    ).toHaveLength(1);
  });

  test("cannot put it on a Bot the deployment shares", async () => {
    // The one that matters most: a skill one person wrote would otherwise change how a Bot that
    // everybody uses answers everybody.
    const response = await asAlice().request(
      "/grants",
      grantBody(aliceSkill, sharedBot),
    );

    expect(response.status).toBe(403);
    expect((await store.listForAgent(sharedBot)).skills).toEqual([]);
  });

  test("cannot enable an MCP tool on anything", async () => {
    const response = await asAlice().request("/grants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "mcp",
        ref: "slack/slack_search_public",
        agentId: aliceBot,
      }),
    });

    expect(response.status).toBe(403);
    expect((await store.listForAgent(aliceBot)).tools).toEqual([]);
  });

  test("sees the deployment's skills and their own, and not somebody else's", async () => {
    const body = (await (await asAlice().request("/")).json()) as {
      skills: { slug: string }[];
    };
    const slugs = body.skills.map((skill) => skill.slug);

    expect(slugs).toContain(aliceSkill);
    expect(slugs).toContain(deploymentSkill);
    expect(slugs).not.toContain(bobSkill);
  });
});

afterAll(async () => {
  await database.$client.close();
});
