import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import type { AgentActor } from "../src/agents/profile-types";
import { createDatabase } from "../src/db/client";
import {
  agents,
  enterpriseSettings,
  pluginGrants,
  skills,
  users,
} from "../src/db/schema";
import type { ImportBundle } from "../src/import/bundle";
import { mapModel } from "../src/import/models";
import { applyBundle, planBundle } from "../src/import/plan";
import { skillsGivenSetting } from "../src/plugins/personal-defaults";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * #441. An imported skill was stored and granted to nobody, so the Bot that brought it never saw
 * it; and the personal edition then gave every skill of the installation to every imported Bot.
 */
const configured = process.env.TEST_DATABASE_URL?.trim();
const owner = "import-skills-441-owner";
const ANA = "agent_skills441_ana";
const BIA = "agent_skills441_bia";
const SLUGS = ["s441-comum", "s441-so-da-ana"];

const skill = (agent: string, slug: string) => ({
  key: `${agent}:${slug}`,
  slug,
  title: slug,
  summary: "Resumo",
  instructions: `Passos de ${slug}`,
});
const bot = (id: string, name: string, slugs: string[]) => ({
  key: id,
  id,
  name,
  title: "Pesquisa",
  roleDescription: "Pesquisa",
  instructions: `Instruções de ${name}`,
  model: null,
  effort: null,
  skills: slugs.map((slug) => skill(id, slug)),
  routines: [],
  memories: [],
});
const bundle = {
  format: "turno.bundle",
  version: 1,
  source: { app: "openbot", ref: "openbot", name: "OpenBot" },
  agents: [bot(ANA, "Ana", SLUGS), bot(BIA, "Bia", [SLUGS[0]!])],
  skills: [],
  channels: [],
  leftOut: [],
  accounts: [],
  connections: [],
} as unknown as ImportBundle;

test("a Codex agent keeps its model on the OpenAI account", () => {
  expect(mapModel("codex/gpt-6-luna", "medium")).toEqual({
    provider: "openai",
    model: "gpt-6-luna",
    effort: "medium",
  });
});

describe.skipIf(!configured)("#441 the imported Bot has its own skills", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const actor: AgentActor = { id: owner, role: "user" };
  const granted = async () =>
    (
      await database
        .select({ agent: pluginGrants.agentId, ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(inArray(pluginGrants.agentId, [ANA, BIA]))
    )
      .map((row) => `${row.agent}:${row.ref}`)
      .sort();
  const clean = async () => {
    await database.delete(agents).where(inArray(agents.id, [ANA, BIA]));
    await database.delete(skills).where(inArray(skills.slug, SLUGS));
    await database
      .delete(enterpriseSettings)
      .where(
        inArray(enterpriseSettings.key, [
          skillsGivenSetting(ANA),
          skillsGivenSetting(BIA),
        ]),
      );
    await database.delete(users).where(eq(users.id, owner));
  };
  beforeAll(async () => {
    await clean();
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.com`, name: owner });
  });
  afterAll(async () => {
    await clean();
    await database.$client.close();
  });

  test("each Bot gets the skills it came with, and only those", async () => {
    await applyBundle(
      database,
      actor,
      bundle,
      await planBundle(database, actor, bundle),
    );
    expect(await granted()).toEqual([
      `${ANA}:s441-comum`,
      `${ANA}:s441-so-da-ana`,
      `${BIA}:s441-comum`,
    ]);
    const marked = await database
      .select({ key: enterpriseSettings.key })
      .from(enterpriseSettings)
      .where(
        inArray(enterpriseSettings.key, [
          skillsGivenSetting(ANA),
          skillsGivenSetting(BIA),
        ]),
      );
    expect(marked).toHaveLength(2);
  });

  test("a later import does not give back a skill the person took away", async () => {
    await database
      .delete(pluginGrants)
      .where(
        and(
          eq(pluginGrants.agentId, ANA),
          eq(pluginGrants.ref, "s441-so-da-ana"),
        ),
      );
    await applyBundle(
      database,
      actor,
      bundle,
      await planBundle(database, actor, bundle),
    );
    expect(await granted()).toEqual([`${ANA}:s441-comum`, `${BIA}:s441-comum`]);
  });
});
