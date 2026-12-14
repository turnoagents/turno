import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { join } from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import type { AgentActor } from "../src/agents/profile-types";
import { createDatabase } from "../src/db/client";
import { agentModelSettings, modelAccounts, users } from "../src/db/schema";
import { readOpenBotFile } from "../src/import/bundle";
import { applyBundle, mapModel, planBundle } from "../src/import/plan";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const owner = "import-models-owner";
const FIXTURES = join(import.meta.dir, "fixtures", "import");

describe.skipIf(!configured)("the team's OpenBot models (#232)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const actor: AgentActor = { id: owner, role: "user" };

  const cleanup = async () => {
    await database.execute(
      sql`DELETE FROM agents WHERE id IN (SELECT agent_id FROM agent_profiles WHERE owner_user_id = ${owner})`,
    );
    await database.delete(users).where(eq(users.id, owner));
  };

  beforeAll(async () => {
    await cleanup();
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test`, name: owner });
  });

  afterAll(async () => {
    await cleanup();
    await database.$client.close();
  });

  test("mapModel keeps Claude, CommandCode and the team's efforts", () => {
    expect(mapModel("claude-code/claude-sonnet-5.5", null)).toEqual({
      provider: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(mapModel("anthropic/claude-opus-5.5", "max")).toEqual({
      provider: "claude-code",
      model: "claude-opus-5-5",
      effort: "max",
    });
    expect(mapModel("commandcode/deepseek/deepseek-v4.1-flash", "max")).toEqual(
      {
        provider: "commandcode",
        model: "deepseek/deepseek-v4.1-flash",
        effort: "max",
      },
    );
    expect(mapModel("commandcode-claude/claude-haiku-5-5", null)).toEqual({
      provider: "commandcode-anthropic",
      model: "claude-haiku-5-5",
    });
    expect(mapModel("acme/modelo-x", null)).toBeNull();
  });

  test("the team transfer becomes the right models and fallback, and the unknown becomes a warning", async () => {
    /*
     * #544: a model is only kept when its provider has an account here, so this test connects the
     * two the fixture's agents use before planning. What it proves is the mapping; the "no
     * account" case is its own test below.
     */
    await database.insert(modelAccounts).values([
      {
        ownerType: "person",
        ownerUserId: owner,
        provider: "commandcode",
        label: "commandoCode",
        kind: "api_key",
        poolEntryId: "pool-cc-mapping",
        priority: 0,
        status: "ok",
      },
      {
        ownerType: "person",
        ownerUserId: owner,
        provider: "claude-code",
        label: "Claude",
        kind: "subscription",
        poolEntryId: "pool-claude-mapping",
        priority: 1,
        status: "ok",
      },
      // The fallback in the fixture is CommandCode's Claude line, a pool of its own (#544).
      {
        ownerType: "person",
        ownerUserId: owner,
        provider: "commandcode-anthropic",
        label: "commandoCode Claude",
        kind: "api_key",
        poolEntryId: "pool-cc-anthropic-mapping",
        priority: 2,
        status: "ok",
      },
    ]);
    const bundle = readOpenBotFile(join(FIXTURES, "team-models.json"));
    expect(bundle.agents).toHaveLength(8);
    const plan = await planBundle(database, actor, bundle);
    const agentOf = (id: string) =>
      bundle.agents.find((agent) => agent.id === id)!;
    expect(
      mapModel(
        agentOf("agent_team_iris").model,
        agentOf("agent_team_iris").effort,
      ),
    ).toEqual({
      provider: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(
      mapModel(
        agentOf("agent_team_pixel").model,
        agentOf("agent_team_pixel").effort,
      ),
    ).toEqual({
      provider: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(
      mapModel(
        agentOf("agent_team_atlas").model,
        agentOf("agent_team_atlas").effort,
      ),
    ).toEqual({
      provider: "claude-code",
      model: "claude-opus-5-5",
    });
    for (const id of [
      "agent_team_vertice",
      "agent_team_nexus",
      "agent_team_prisma",
      "agent_team_sentinel",
    ])
      expect(mapModel(agentOf(id).model, agentOf(id).effort)).toEqual({
        provider: "commandcode",
        model: "deepseek/deepseek-v4.1-flash",
        effort: "max",
      });
    expect(
      mapModel(agentOf("agent_team_no_equivalent").model, null),
    ).toBeNull();
    expect(plan.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "agent_team_no_equivalent:model",
          code: "model_not_in_catalog",
        }),
        expect.objectContaining({
          key: "agent_team_no_equivalent:backup:acme/reserva-x",
          code: "backup_model_not_in_catalog",
        }),
      ]),
    );

    const applied = await applyBundle(database, actor, bundle, plan);
    expect(applied.created).toBeGreaterThan(0);
    const rows = await database.select().from(agentModelSettings);
    const byAgent = new Map(rows.map((row) => [row.agentId, row]));

    expect(byAgent.get("agent_team_iris")?.model).toEqual({
      provider: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(byAgent.get("agent_team_atlas")?.model).toEqual({
      provider: "claude-code",
      model: "claude-opus-5-5",
    });
    const commandCode = byAgent.get("agent_team_vertice");
    expect(commandCode?.model).toEqual({
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
      effort: "max",
    });
    expect(commandCode?.fallback).toEqual({
      policy: "auto",
      order: [{ provider: "commandcode-anthropic", model: "claude-haiku-5-5" }],
    });
    expect(byAgent.has("agent_team_no_equivalent")).toBe(false);
  });
});

/*
 * #544. THE IMPORT USED TO SAVE A MODEL NOBODY COULD RUN.
 *
 * An agent imported from OpenBot arrives naming the model it ran on there — Claude Opus, a
 * CommandCode model — and the import saved that mapping whether or not this deployment held an
 * account for the provider. The Bot then failed its first message with "this model isn't in your
 * plan", and the person had to fix it Bot by Bot. The tests below pin both halves: the plan says
 * the Bot is waiting for an account, and the apply stores no model for it, so the catalogue's
 * reachable default answers.
 */
describe.skipIf(!configured)(
  "#544 an imported Bot keeps a model only when its account is here",
  () => {
    const database = createDatabase(testDatabaseUrl(), TEST_POOL);
    const actor: AgentActor = { id: owner, role: "user" };
    const FIXTURE = join(FIXTURES, "team-models.json");

    /*
     * Each test needs the account state it sets up, and the database is shared with the older
     * describe above: the imported Bots and the accounts are removed before every test so the
     * "waiting" case never inherits the "connected" one.
     */
    const reset = async () => {
      await database.execute(
        sql`DELETE FROM agents WHERE id IN (SELECT agent_id FROM agent_profiles WHERE owner_user_id = ${owner})`,
      );
      await database
        .delete(modelAccounts)
        .where(eq(modelAccounts.ownerUserId, owner));
    };
    beforeEach(reset);

    beforeAll(async () => {
      await database
        .insert(users)
        .values({ id: owner, email: `${owner}@example.com`, name: owner })
        .onConflictDoNothing();
    });

    test("with no account connected, every imported Bot waits for one and saves no model", async () => {
      const bundle = readOpenBotFile(FIXTURE);
      const plan = await planBundle(database, actor, bundle);
      const awaiting = plan.agents.filter((agent) => agent.awaitingAccount);
      expect(awaiting.length).toBeGreaterThan(0);
      const applied = await applyBundle(database, actor, bundle, plan);
      expect(applied.created).toBeGreaterThan(0);
      const rows = await database
        .select()
        .from(agentModelSettings)
        .where(
          inArray(
            agentModelSettings.agentId,
            awaiting.map((agent) => agent.id),
          ),
        );
      expect(rows).toEqual([]);
    });

    test("with the provider's account connected, the model is kept and marked as not waiting", async () => {
      await database.insert(modelAccounts).values({
        ownerType: "person",
        ownerUserId: owner,
        provider: "commandcode",
        label: "commandoCode",
        kind: "api_key",
        poolEntryId: "pool-cc-544",
        priority: 0,
        status: "ok",
      });
      const bundle = readOpenBotFile(FIXTURE);
      const plan = await planBundle(database, actor, bundle);
      const deepSeek = plan.agents.find(
        (agent) => agent.id === "agent_team_vertice",
      );
      expect(deepSeek?.awaitingAccount).toBe(false);
      const applied = await applyBundle(database, actor, bundle, plan);
      expect(applied.created).toBeGreaterThan(0);
      const [row] = await database
        .select()
        .from(agentModelSettings)
        .where(eq(agentModelSettings.agentId, "agent_team_vertice"));
      expect(row?.model).toMatchObject({
        provider: "commandcode",
        model: "deepseek/deepseek-v4.1-flash",
      });
    });
  },
);
