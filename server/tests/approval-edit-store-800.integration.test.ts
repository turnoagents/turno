import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { detectEditableDraft } from "../src/approvals/editable-draft";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { type ApprovalCandidate, approvalAction } from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { approvalRequests } from "../src/db/schema/approvals";
import { auditEvents, users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/** Editing a message before allowing it (#800), in PostgreSQL: one edit wins, once. */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `edit-${randomUUID()}`;
const owner = `${prefix}-owner`;
const stranger = `${prefix}-stranger`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const opened: string[] = [];

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: stranger, email: `${stranger}@example.test` },
  ]);
  await store.setEnabled(owner, true);
});
afterAll(async () => {
  if (opened.length)
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, opened),
        ),
      );
  await database.delete(users).where(inArray(users.id, [owner, stranger]));
  await database.$client.close();
});

const DRAFT = {
  to: "ana@example.test",
  cc: ["rui@example.test"],
  subject: "Proposal",
  body: `${"A long paragraph. ".repeat(300)}Regards`,
};
function email(): ApprovalCandidate {
  return {
    actorId: owner,
    botId: `${prefix}-bot`,
    toolRef: "mcp/gmail/gmail_send_email",
    effect: "write",
    scope: "gmail",
    args: DRAFT,
    target: {},
    continuation: {
      runId: randomUUID(),
      threadId: `${prefix}-thread`,
      toolCallId: randomUUID(),
      toolName: "gmail_send_email",
      args: DRAFT,
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
}
async function asked() {
  const action = approvalAction(email());
  const request = await store.open(action);
  opened.push(request.id);
  return { action, id: request.id };
}

test("two edits at once: one is kept whole, the other is told it was decided", async () => {
  const { id, action } = await asked();
  await expect(service.getDraft(stranger, id)).rejects.toThrow();
  const draft = await service.getDraft(owner, id);
  expect(draft.body).toBe(DRAFT.body);

  const tries = await Promise.allSettled(
    ["first", "second"].map((word) =>
      service.decide(owner, id, "allow_once", undefined, {
        edited: { subject: "Proposal", body: `${DRAFT.body} ${word}` },
        revision: draft.revision,
      }),
    ),
  );
  const won = tries.findIndex((result) => result.status === "fulfilled");
  expect(tries.filter((result) => result.status === "fulfilled")).toHaveLength(
    1,
  );
  const [row] = await database
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, id));
  expect(row?.action.args).toEqual({
    ...DRAFT,
    body: `${DRAFT.body} ${["first", "second"][won]}`,
  });
  expect(row?.actionDigest).not.toBe(action.actionDigest);
  expect(
    await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(and(eq(workItems.kind, "approval.resume"), eq(workItems.key, id))),
  ).toEqual([{ key: id }]);

  const trail = await database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.actorUserId, owner), eq(auditEvents.targetId, id)),
    );
  const edits = trail.filter(({ payload }) => payload?.edited === true);
  expect(edits).toHaveLength(1);
  expect(JSON.stringify(edits)).not.toContain("A long paragraph");
});

test("the agent's own repeat never sends the old words, and reads the result once it is sent", async () => {
  const { id, action } = await asked();
  const { revision } = await service.getDraft(owner, id);
  await service.decide(owner, id, "allow_once", undefined, {
    edited: { subject: "Proposal v2", body: "Corrected." },
    revision,
  });
  await expect(service.gate({ ...action })).rejects.toThrow("changed");

  const sent: unknown[] = [];
  await service.resume(owner, id, {
    validate: async (approved) => approved,
    execute: async (approved) => {
      sent.push(approved.args);
      return "Sent.";
    },
    continue: async () => undefined,
  });
  expect(sent).toEqual([
    { ...DRAFT, subject: "Proposal v2", body: "Corrected." },
  ]);
  const again = await service.gate({ ...action });
  expect(String(again?.replay)).toContain("Corrected.");
  expect(sent).toHaveLength(1);
});

test("a message with a second text is not offered for editing", () => {
  const slack = (args: Record<string, unknown>) =>
    detectEditableDraft({ toolRef: "mcp/slack/slack_send_message", args });
  expect(slack({ channel: "C1", text: "Hi" })?.bodyKey).toBe("text");
  expect(
    slack({ channel: "C1", text: "Hi", markdown_text: "*Hi*" }),
  ).toBeNull();
  expect(slack({ channel: "C1", text: "Hi", blocks: [{}] })).toBeNull();
});
