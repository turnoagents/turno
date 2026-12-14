import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createDatabase } from "../src/db/client";
import { approvalReviewerChecks } from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `check-${randomUUID()}`;
const owner = `${prefix}-owner`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const signature = `${prefix}-signature`;

const input = {
  ownerUserId: owner,
  threadId: `${prefix}-thread`,
  botId: `${prefix}-bot`,
  toolRef: "mcp/notion/update_page",
  effect: "write",
  scope: "notion",
  kind: null,
  signature,
  label: "notion: update page",
};

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
});
afterAll(async () => {
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

test("a check is listed in Permitido nesta conversa, revocable, and gone after revoke", async () => {
  await store.policy?.saveReviewerCheck?.(input);
  const found = await store.policy?.reviewerCheck?.(
    owner,
    input.threadId,
    signature,
  );
  expect(found).toMatchObject({ label: input.label, kind: null });

  const inbox = await service.inbox(owner);
  expect(inbox.conversationGrants).toContainEqual(
    expect.objectContaining({
      source: "reviewer",
      label: input.label,
      threadId: input.threadId,
      botId: input.botId,
      toolRef: input.toolRef,
    }),
  );

  const check = (await store.policy?.allReviewerChecks?.(owner))?.[0];
  if (!check) throw new Error("missing check");
  await service.revokeConversationGrant(owner, check.id);
  const afterRevoke = await store.policy?.reviewerCheck?.(
    owner,
    input.threadId,
    signature,
  );
  expect(afterRevoke).toBeUndefined();
  expect(await store.policy?.allReviewerChecks?.(owner)).toEqual([]);
});

test("a check older than 24 hours no longer matches", async () => {
  await store.policy?.saveReviewerCheck?.(input);
  await database
    .update(approvalReviewerChecks)
    .set({ lastUsedAt: sql`now() - interval '25 hours'` })
    .where(eq(approvalReviewerChecks.ownerUserId, owner));
  const afterExpiry = await store.policy?.reviewerCheck?.(
    owner,
    input.threadId,
    signature,
  );
  expect(afterExpiry).toBeUndefined();
  expect(await store.policy?.allReviewerChecks?.(owner)).toEqual([]);
});

test("changing the mode to Manual expires every check", async () => {
  await store.policy?.saveReviewerCheck?.(input);
  expect(await store.policy?.allReviewerChecks?.(owner)).toHaveLength(1);
  await service.setPreferences(owner, { mode: "manual" });
  expect(await store.policy?.allReviewerChecks?.(owner)).toEqual([]);
  const afterManual = await store.policy?.reviewerCheck?.(
    owner,
    input.threadId,
    signature,
  );
  expect(afterManual).toBeUndefined();
});
