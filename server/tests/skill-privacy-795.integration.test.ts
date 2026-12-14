/**
 * Task 54 (#795): the real Learning sharing store persists the cleaned copy and the real open-skill
 * index (`openSources`, wired as `openSkillIndex.sources()`) serves it.
 */
import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { createLearningSharingStore } from "../src/learning/sharing";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `skill-copy-${randomUUID()}`;
const owner = `${prefix}-owner`;

afterAll(async () => {
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

test("setSkillOpen persists shared_body and the real openSources serves it", async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  const sharing = createLearningSharingStore(database);
  await sharing.setMode(owner, "choose");
  await sharing.setSkillOpen(owner, "deploy-check", true, {
    sharedBody: "clean body without the email",
    sourceDigest: "digest-of-the-original",
  });

  const sources = await sharing.openSources();
  const source = sources.find((entry) => entry.userId === owner);
  expect(source?.sharedBodies?.get("deploy-check")).toEqual({
    body: "clean body without the email",
    sourceDigest: "digest-of-the-original",
  });

  await sharing.setSkillOpen(owner, "deploy-check", true, {
    sharedBody: null,
    sourceDigest: null,
  });
  const afterAsIs = await sharing.openSources();
  const asIsSource = afterAsIs.find((entry) => entry.userId === owner);
  expect(asIsSource?.sharedBodies?.has("deploy-check") ?? false).toBe(false);
});
