import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { agentProfiles } from "../src/db/schema/coworker";
import { pluginGrants, skills } from "../src/db/schema/plugins";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The skill a ready-made agent carries, against the real database.
 *
 * The route tests prove the install calls this. This one proves the half that only Postgres can:
 * the copy is the person's, the grant lands with it, a name somebody else already took is not
 * overwritten, and a failed grant leaves no orphan skill behind.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const owner = `template-skill-owner-${suite}`;
const other = `template-skill-other-${suite}`;
const bot = `template-skill-bot-${suite}`;
const secondBot = `template-skill-bot-2-${suite}`;
const base = `revisao-de-entrega-${suite}`;
const title = `Revisão de entrega ${suite}`;

const store = createPluginStore({
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
  brokerProvider: "composio",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

async function addBot(id: string, ownerUserId: string) {
  await database
    .insert(agents)
    .values({ id, name: id, type: "built_in", configuration: {} });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId,
    title: id,
    roleDescription: "Reviews a delivery.",
    avatarSeed: id,
    visibility: "private",
  });
}

const rowsAt = (slug: string) =>
  database.select().from(skills).where(eq(skills.slug, slug));
const grantAt = (slug: string) =>
  database
    .select()
    .from(pluginGrants)
    .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)));

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: other, email: `${other}@example.test` },
  ]);
  await addBot(bot, owner);
  await addBot(secondBot, owner);
});

afterAll(async () => {
  const bots = [bot, secondBot];
  await database
    .delete(pluginGrants)
    .where(
      and(eq(pluginGrants.kind, "skill"), inArray(pluginGrants.agentId, bots)),
    );
  await database.delete(skills).where(like(skills.slug, `%${suite}%`));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.delete(users).where(inArray(users.id, [owner, other]));
  await database.$client.close();
});

test("writes the person's own copy and gives it to the Bot", async () => {
  const slug = await store.installTemplateSkill({
    ownerUserId: owner,
    by: `${owner}@example.test`,
    agentId: bot,
    title,
    summary: "Passo a passo para revisar uma entrega.",
    instructions: "Nunca aprove sem evidência.",
  });
  expect(slug).toBe(base);
  const [row] = await rowsAt(base);
  expect(row).toMatchObject({
    ownerUserId: owner,
    origin: "yours",
    status: "active",
    title,
    instructions: "Nunca aprove sem evidência.",
  });
  const [grant] = await grantAt(base);
  expect(grant).toMatchObject({
    agentId: bot,
    grantedBy: `${owner}@example.test`,
  });
});

test("a name somebody else already took gets the next number, and their text is kept", async () => {
  await database.insert(skills).values({
    id: `${base}-2`,
    slug: `${base}-2`,
    ownerUserId: other,
    title,
    summary: "Da outra pessoa.",
    instructions: "Texto da outra pessoa.",
    origin: "yours",
  });
  const slug = await store.installTemplateSkill({
    ownerUserId: owner,
    by: `${owner}@example.test`,
    agentId: secondBot,
    title,
    summary: "Passo a passo para revisar uma entrega.",
    instructions: "Nunca aprove sem evidência.",
  });
  expect(slug).toBe(`${base}-3`);
  const [theirs] = await rowsAt(`${base}-2`);
  expect(theirs?.instructions).toBe("Texto da outra pessoa.");
  expect(theirs?.ownerUserId).toBe(other);
  const [grant] = await grantAt(`${base}-3`);
  expect(grant?.agentId).toBe(secondBot);
});

test("a failed grant leaves no orphan skill behind", async () => {
  const failedTitle = `Entrega falha ${suite}`;
  const failedSlug = `entrega-falha-${suite}`;
  await expect(
    store.installTemplateSkill({
      ownerUserId: owner,
      by: `${owner}@example.test`,
      agentId: "no-such-bot",
      title: failedTitle,
      summary: "Não deve ficar.",
      instructions: "Nunca aprove sem evidência.",
    }),
  ).rejects.toThrow();
  expect(await rowsAt(failedSlug)).toEqual([]);
});
