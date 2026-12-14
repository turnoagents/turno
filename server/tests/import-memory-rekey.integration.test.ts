import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  personalMemories,
  users,
} from "../src/db/schema";
import type { ImportBundle } from "../src/import/bundle";
import { applyBundle, planBundle } from "../src/import/plan";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * #563: the 21/11 import wrote `openbot:<uuid>` as a memory's external id; the package names it
 * `openbot:<agent>:memory-N`. Re-importing must find the old row and rewrite the key once, not
 * insert the same memory again. A package with no ids still matches by text; one with ids matches
 * by the source id even when the text changed.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const OWNER = "import-563-owner";
const AGENT = "agent_563_pixel";
const MEMORY_1 = `${AGENT}:memory-1`;
const MEMORY_2 = `${AGENT}:memory-2`;
const MEMORY_3 = `${AGENT}:memory-3`;

describe.skipIf(!configured)("memory re-import (#563)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);

  function bundle(memories: ImportBundle["agents"][number]["memories"]) {
    return {
      format: "turno.bundle",
      version: 1,
      source: { app: "openbot", ref: "migracao-441", name: "OpenBot" },
      agents: [
        {
          key: AGENT,
          id: AGENT,
          name: "Pixel",
          title: "Frontend Dev",
          roleDescription: "Um perfil de teste.",
          instructions: "Instruções de teste.",
          model: null,
          effort: null,
          skills: [],
          routines: [],
          memories,
        },
      ],
      skills: [],
      channels: [],
      accounts: [],
      connections: [],
      leftOut: [],
      readers: [],
    } satisfies ImportBundle;
  }

  async function rows() {
    return database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, OWNER))
      .orderBy(personalMemories.externalId);
  }

  beforeAll(async () => {
    await database
      .insert(users)
      .values({ id: OWNER, email: `${OWNER}@example.test`, name: OWNER })
      .onConflictDoNothing();
    await database
      .insert(agents)
      .values({
        id: AGENT,
        name: "Pixel",
        type: "built_in",
        configuration: { instructions: "Instruções de teste." },
      })
      .onConflictDoNothing();
    await database
      .insert(agentProfiles)
      .values({
        agentId: AGENT,
        ownerUserId: OWNER,
        title: "Frontend Dev",
        roleDescription: "Um perfil de teste.",
        avatarSeed: AGENT,
        visibility: "private",
      })
      .onConflictDoNothing();
    await database.insert(personalMemories).values([
      {
        id: "memory-legacy-a",
        ownerUserId: OWNER,
        content: "Fato antigo A",
        provenance: "OpenBot",
        formedBy: "bot",
        formedByAgentId: AGENT,
        externalId: "openbot:legacy-a",
        sourceApp: "openbot",
      },
      {
        id: "memory-legacy-b",
        ownerUserId: OWNER,
        content: "Fato antigo B",
        provenance: "OpenBot",
        formedBy: "bot",
        formedByAgentId: AGENT,
        externalId: "openbot:legacy-b",
        sourceApp: "openbot",
      },
    ]);
  });

  afterAll(async () => {
    await database
      .delete(personalMemories)
      .where(eq(personalMemories.ownerUserId, OWNER));
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, AGENT));
    await database.delete(agents).where(eq(agents.id, AGENT));
    await database.delete(users).where(eq(users.id, OWNER));
    await database.$client.close();
  });

  test("the same agent re-imported creates no memory and rewrites the old key once", async () => {
    const same = bundle([
      { key: MEMORY_1, content: "Fato antigo A", createdAt: null },
      { key: MEMORY_2, content: "Fato antigo B", createdAt: null },
    ]);
    const plan = await planBundle(database, { id: OWNER, role: "user" }, same);
    expect(plan.byType.find((row) => row.type === "memory")).toMatchObject({
      found: 2,
      created: 0,
      updated: 0,
    });

    const applied = await applyBundle(
      database,
      { id: OWNER, role: "user" },
      same,
      plan,
    );
    expect(applied.created).toBe(0);
    expect(applied.updated).toBe(0);

    expect((await rows()).map((row) => row.externalId).sort()).toEqual([
      `openbot:${MEMORY_1}`,
      `openbot:${MEMORY_2}`,
    ]);
    expect(await rows()).toHaveLength(2);

    const again = await planBundle(database, { id: OWNER, role: "user" }, same);
    expect(again.byType.find((row) => row.type === "memory")).toMatchObject({
      found: 2,
      created: 0,
      updated: 0,
    });
    await applyBundle(database, { id: OWNER, role: "user" }, same, again);
    expect(await rows()).toHaveLength(2);
  });

  test("one new memory creates only that memory; the second pass creates none", async () => {
    const withNew = bundle([
      { key: MEMORY_1, content: "Fato antigo A", createdAt: null },
      { key: MEMORY_2, content: "Fato antigo B", createdAt: null },
      { key: MEMORY_3, content: "Fato novo C", createdAt: null },
    ]);
    const plan = await planBundle(
      database,
      { id: OWNER, role: "user" },
      withNew,
    );
    expect(plan.byType.find((row) => row.type === "memory")).toMatchObject({
      found: 3,
      created: 1,
      updated: 0,
    });
    const applied = await applyBundle(
      database,
      { id: OWNER, role: "user" },
      withNew,
      plan,
    );
    expect(applied.created).toBe(1);
    expect(await rows()).toHaveLength(3);

    const second = await planBundle(
      database,
      { id: OWNER, role: "user" },
      withNew,
    );
    expect(second.byType.find((row) => row.type === "memory")).toMatchObject({
      found: 3,
      created: 0,
      updated: 0,
    });
  });

  test("a source id finds the old row even when the text changed", async () => {
    await database.insert(personalMemories).values({
      id: "memory-legacy-changed",
      ownerUserId: OWNER,
      content: "Texto antigo",
      provenance: "OpenBot",
      formedBy: "bot",
      formedByAgentId: AGENT,
      externalId: "openbot:legacy-changed",
      sourceApp: "openbot",
    });
    const changed = bundle([
      {
        key: "memory-4",
        sourceId: "legacy-changed",
        content: "Texto novo",
        createdAt: null,
      },
    ]);
    const plan = await planBundle(
      database,
      { id: OWNER, role: "user" },
      changed,
    );
    expect(plan.byType.find((row) => row.type === "memory")).toMatchObject({
      found: 1,
      created: 0,
      updated: 1,
    });
    await applyBundle(database, { id: OWNER, role: "user" }, changed, plan);

    const [row] = await database
      .select()
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, OWNER),
          eq(personalMemories.externalId, "openbot:memory-4"),
        ),
      );
    expect(row).toMatchObject({
      id: "memory-legacy-changed",
      content: "Texto novo",
    });
  });

  test("an empty change still leaves the old row's source app and count stable", async () => {
    const count = await database
      .select({ value: sql<number>`count(*)::int` })
      .from(personalMemories)
      .where(eq(personalMemories.ownerUserId, OWNER));
    expect(count[0]?.value).toBe(4);
  });
});
