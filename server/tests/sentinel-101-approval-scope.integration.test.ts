import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { decideAction } from "../src/approvals/policy";
import { createApprovalStore } from "../src/approvals/store";
import { type ApprovalCandidate, approvalAction } from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Sentinel attack for task 101 (#811): the server's saved "Always allow" must not reach
 * farther than the card says. The card names the Bot and says "in any conversation; other
 * agents still ask"; the stored rule is owner + Bot + tool + effect + target + account + kind.
 *
 * These tests try every dimension the rule must not cross: another Bot, another person,
 * another tool, another effect, another target, another account, another kind, and another
 * conversation for the "for this conversation" answer.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createApprovalStore(database);
const prefix = `sentinel101-811-${randomUUID()}`;
const alice = `${prefix}-alice`;
const bob = `${prefix}-bob`;
const botA = `${prefix}-bot-a`;
const botB = `${prefix}-bot-b`;

beforeAll(async () => {
  await database.insert(users).values([
    { id: alice, email: `${alice}@example.test`, name: "Alice" },
    { id: bob, email: `${bob}@example.test`, name: "Bob" },
  ]);
});

afterAll(async () => {
  await database.$client.close();
});

function candidate(
  overrides: Partial<ApprovalCandidate> & {
    actorId?: string;
    botId?: string;
    threadId?: string;
    toolRef?: string;
    effect?: string;
    scope?: string;
    account?: string;
    policy?: unknown;
  } = {},
): ApprovalCandidate {
  const actorId = overrides.actorId ?? alice;
  const botId = overrides.botId ?? botA;
  const threadId = overrides.threadId ?? `${prefix}-thread-1`;
  return {
    actorId,
    botId,
    toolRef: overrides.toolRef ?? "computer_write_file",
    effect: overrides.effect ?? "write",
    scope: overrides.scope ?? "workspace-notes",
    ...(overrides.account ? { account: overrides.account } : {}),
    args: { path: "notes.txt", contents: "ok" },
    target: { filePath: "workspace-notes/notes.txt" },
    ...(overrides.policy ? { policy: overrides.policy } : {}),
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
  } as ApprovalCandidate;
}

async function open(overrides: Parameters<typeof candidate>[0] = {}) {
  return store.open(approvalAction(candidate(overrides)));
}

describe("Sentinel 101 — #811 standing allow scope", () => {
  test("allow_always stores the Bot-wide rule and applies it in another conversation of the same Bot", async () => {
    const first = await open();
    expect(first.status).toBe("pending");
    await store.decide(alice, first.id, "allow_always");

    const rules = await store.rules(alice);
    const rule = rules.find(
      (entry) =>
        entry.botId === botA &&
        entry.ownerUserId === alice &&
        entry.toolRef === "computer_write_file" &&
        entry.effect === "write" &&
        entry.scope === "workspace-notes",
    );
    expect(rule).toBeDefined();
    expect("threadId" in (rule ?? {})).toBe(false);

    // The card says "in any conversation": another conversation of the same Bot is covered.
    const anotherConversation = await open({
      threadId: `${prefix}-thread-2`,
    });
    expect(anotherConversation.status).toBe("approved");
  });

  test("the saved rule never reaches another Bot", async () => {
    const other = await open({ botId: botB, threadId: `${prefix}-thread-b` });
    expect(other.status).toBe("pending");
  });

  test("the saved rule never reaches another person using the same Bot", async () => {
    const other = await open({
      actorId: bob,
      threadId: `${prefix}-thread-bob`,
    });
    expect(other.status).toBe("pending");
  });

  test("the saved rule never reaches another tool, effect, target or account", async () => {
    const differentTool = await open({
      toolRef: "computer_edit_file",
      threadId: `${prefix}-thread-tool`,
    });
    const differentEffect = await open({
      effect: "read",
      threadId: `${prefix}-thread-effect`,
    });
    const differentScope = await open({
      scope: "workspace-other",
      threadId: `${prefix}-thread-scope`,
    });
    const differentAccount = await open({
      account: "work",
      threadId: `${prefix}-thread-account`,
    });
    expect(differentTool.status).toBe("pending");
    expect(differentEffect.status).toBe("pending");
    expect(differentScope.status).toBe("pending");
    expect(differentAccount.status).toBe("pending");
  });

  test("'allow for this conversation' does not leave its conversation", async () => {
    const first = await open({
      threadId: `${prefix}-conversation-1`,
      toolRef: "computer_edit_file",
      scope: "workspace-conversation",
    });
    await store.decide(alice, first.id, "allow_conversation");

    const sameConversation = await open({
      threadId: `${prefix}-conversation-1`,
      toolRef: "computer_edit_file",
      scope: "workspace-conversation",
    });
    // A conversation grant is not a stored rule; the store's open() path only reads rules, so
    // this direct probe stays pending. The policy layer is where the grant is applied.
    expect(sameConversation.status).toBe("pending");

    const otherConversation = await open({
      threadId: `${prefix}-conversation-2`,
      toolRef: "computer_edit_file",
      scope: "workspace-conversation",
    });
    expect(otherConversation.status).toBe("pending");
  });

  test("a rule saved by Bob does not answer for Alice", async () => {
    const bobFirst = await open({
      actorId: bob,
      botId: botB,
      threadId: `${prefix}-bob-thread`,
      toolRef: "computer_edit_file",
      scope: "bob-folder",
    });
    await store.decide(bob, bobFirst.id, "allow_always");

    const aliceSameAction = await open({
      actorId: alice,
      botId: botB,
      threadId: `${prefix}-alice-botb`,
      toolRef: "computer_edit_file",
      scope: "bob-folder",
    });
    expect(aliceSameAction.status).toBe("pending");
  });
});

test("the real policy keeps a sending rule for its Bot and asks for another", async () => {
  const send = (botId: string, actorId = alice) =>
    candidate({
      actorId,
      botId,
      threadId: `${prefix}-send-${botId}`,
      toolRef: "mcp/gmail/GMAIL_SEND_EMAIL",
      effect: "write",
      scope: "team@example.com",
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        reason: "Sending something to other people asks you first.",
      },
    });

  const first = await store.open(approvalAction(send(botA)));
  await store.decide(alice, first.id, "allow_always");
  const personal = await store.rules(alice);

  const same = await decideAction({
    candidate: send(botA),
    team: [],
    personal,
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
  });
  expect(same.behaviour).toBe("allow");

  const otherBot = await decideAction({
    candidate: send(botB),
    team: [],
    personal,
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
  });
  expect(otherBot.behaviour).toBe("ask");

  const otherPerson = await decideAction({
    candidate: send(botA, bob),
    team: [],
    personal: await store.rules(bob),
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
  });
  expect(otherPerson.behaviour).toBe("ask");
});
