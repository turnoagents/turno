import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { createApprovalStore } from "../src/approvals/store";
import { type ApprovalCandidate, approvalAction } from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #811 — Server acceptance test:
 * "Always allow" saves a standing rule scoped to `botId` (with no `threadId`), so the same Bot
 * is allowed in any other conversation, while another Bot still asks.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `always811-${randomUUID()}`;
const owner = `${prefix}-owner`;
const botA = `${prefix}-bot-a`;
const botB = `${prefix}-bot-b`;
const store = createApprovalStore(database);
const keys: string[] = [];

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  await store.setEnabled(owner, true);
});

afterAll(async () => {
  if (keys.length) {
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, keys),
        ),
      );
  }
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

function makeCandidate(botId: string, threadId: string): ApprovalCandidate {
  return {
    actorId: owner,
    botId,
    toolRef: "computer_write_file",
    effect: "write",
    scope: "workspace-notes",
    args: { path: "notes.txt", contents: "ok" },
    target: { filePath: "workspace-notes/notes.txt" },
    continuation: {
      runId: randomUUID(),
      threadId,
      toolCallId: randomUUID(),
      toolName: "computer_write_file",
      args: { path: "notes.txt", contents: "ok" },
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
}

test("allow_always stores a rule with botId and no threadId, applies in another conversation, and another Bot still asks", async () => {
  const first = await store.open(
    approvalAction(makeCandidate(botA, `${prefix}-thread-1`)),
  );
  keys.push(first.id);
  expect(first.status).toBe("pending");

  await store.decide(owner, first.id, "allow_always");

  const rules = await store.rules(owner);
  const matching = rules.find(
    (rule) =>
      rule.botId === botA &&
      rule.toolRef === "computer_write_file" &&
      rule.scope === "workspace-notes",
  );
  expect(matching).toBeDefined();
  expect(matching?.botId).toBe(botA);
  // No threadId on the standing rule.
  expect("threadId" in (matching ?? {})).toBe(false);

  // Same Bot in a different conversation is automatically approved.
  const otherConversation = await store.open(
    approvalAction(makeCandidate(botA, `${prefix}-thread-2`)),
  );
  keys.push(otherConversation.id);
  expect(otherConversation.status).toBe("approved");

  // Another Bot in the original conversation still asks.
  const otherBot = await store.open(
    approvalAction(makeCandidate(botB, `${prefix}-thread-1`)),
  );
  keys.push(otherBot.id);
  expect(otherBot.status).toBe("pending");
});
