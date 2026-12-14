import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  createReactions,
  reactionSentence,
  type UnsaidReaction,
} from "../src/channels/reactions";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { messageReactions } from "../src/db/schema/reactions";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The reactions store, on the two kinds of conversation it serves (#474).
 *
 * A one-Bot conversation and a group are addressed differently — a thread id, a channel id — and the
 * table says exactly one of the two is set. What is worth pinning here is the part that is easy to
 * get wrong and expensive to debug: a reaction counts once per person and emoji, the two
 * conversations do not see each other's reactions even when a message id collides, and taking one's
 * own back leaves the other person's in place.
 *
 * The routes and their ownership checks are proved in `thread-reactions-474.test.ts`, against a
 * database; this file is only the store.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const reactions = createReactions(database);
const prefix = `reactions-store-474-${randomUUID()}`;
const createdUsers: string[] = [];

afterEach(async () => {
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});

afterAll(async () => {
  await database.$client.close();
});

async function person(name: string): Promise<string> {
  const id = `${prefix}-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@openbot.test`,
    name,
  });
  createdUsers.push(id);
  return id;
}

test("a reaction counts once per person and emoji, and taking one back leaves the rest", async () => {
  const ana = await person("Ana");
  const bruno = await person("Bruno");
  const conversation = { kind: "thread" as const, threadId: `${prefix}-t` };
  const messageId = `${prefix}-m`;

  await reactions.add({ conversation, messageId, userId: ana, emoji: "👍" });
  // A repeat is the same chip, not a second one.
  await reactions.add({ conversation, messageId, userId: ana, emoji: "👍" });
  await reactions.add({ conversation, messageId, userId: bruno, emoji: "👍" });

  const groups =
    (await reactions.forConversation(conversation, ana, [messageId])).get(
      messageId,
    ) ?? [];
  expect(groups).toHaveLength(1);
  expect(groups[0]?.count).toBe(2);
  expect(groups[0]?.mine).toBe(true);
  expect(groups[0]?.people.sort()).toEqual(["Ana", "Bruno"]);

  await reactions.remove({ conversation, messageId, userId: ana, emoji: "👍" });
  const after =
    (await reactions.forConversation(conversation, ana, [messageId])).get(
      messageId,
    ) ?? [];
  expect(after[0]?.count).toBe(1);
  // Ana's own is gone, so the chip is no longer pressed for her.
  expect(after[0]?.mine).toBe(false);
});

test("a thread and a group do not see each other's reactions", async () => {
  const ana = await person("Ana");
  // The same message id in both, which is the case worth proving: ids are minted per conversation.
  const messageId = `${prefix}-same`;
  await reactions.add({
    conversation: { kind: "thread", threadId: `${prefix}-t1` },
    messageId,
    userId: ana,
    emoji: "🔥",
  });
  await reactions.add({
    conversation: { kind: "channel", channelId: `${prefix}-c1` },
    messageId,
    userId: ana,
    emoji: "🎉",
  });

  const thread = (
    await reactions.forConversation(
      { kind: "thread", threadId: `${prefix}-t1` },
      ana,
      [messageId],
    )
  ).get(messageId);
  const channel = (
    await reactions.forConversation(
      { kind: "channel", channelId: `${prefix}-c1` },
      ana,
      [messageId],
    )
  ).get(messageId);
  expect(thread?.map((group) => group.emoji)).toEqual(["🔥"]);
  expect(channel?.map((group) => group.emoji)).toEqual(["🎉"]);
});

test("forgetting a conversation removes only its reactions", async () => {
  const ana = await person("Ana");
  const messageId = `${prefix}-m2`;
  await reactions.add({
    conversation: { kind: "thread", threadId: `${prefix}-gone` },
    messageId,
    userId: ana,
    emoji: "✅",
  });
  await reactions.add({
    conversation: { kind: "thread", threadId: `${prefix}-stays` },
    messageId,
    userId: ana,
    emoji: "✅",
  });

  const removed = await reactions.forget({
    kind: "thread",
    threadId: `${prefix}-gone`,
  });
  expect(removed).toBe(1);
  const stored = await database
    .select({ threadId: messageReactions.threadId })
    .from(messageReactions)
    .where(eq(messageReactions.messageId, messageId));
  expect(stored.map((row) => row.threadId)).toEqual([`${prefix}-stays`]);
});

/*
 * WHAT THE BOT IS TOLD (#474). A reaction is said once, on the next turn, with the emoji, who put it
 * there and a piece of the message it is on — an emoji alone does not say what was liked.
 *
 * THE READ CHANGES NOTHING, and that is the rule the v4 version broke: it marked the rows on the read,
 * so a screen opening the conversation consumed them before any model saw them, and a run that failed
 * lost them. Only `markTold`, called by the run that finished, records them said.
 */
test("a reaction is read without being consumed, and told once its run has finished", async () => {
  const ana = await person("Ana");
  const bruno = await person("Bruno");
  const conversation = { kind: "thread" as const, threadId: `${prefix}-say` };
  const messageId = `${prefix}-said`;
  const texts = new Map([[messageId, "Quanto ficou o relatório de março?"]]);
  const words = (id: string) => texts.get(id);

  await reactions.add({ conversation, messageId, userId: ana, emoji: "🔥" });
  await reactions.add({ conversation, messageId, userId: bruno, emoji: "👍" });

  const first = await reactions.unsaid(conversation, words);
  expect(first.map(({ key: _key, ...rest }) => rest)).toEqual([
    { emoji: "🔥", person: "Ana", said: "Quanto ficou o relatório de março?" },
    {
      emoji: "👍",
      person: "Bruno",
      said: "Quanto ficou o relatório de março?",
    },
  ]);

  // READING AGAIN, as a screen or a run that then failed would: the same rows, nothing consumed.
  const again = await reactions.unsaid(conversation, words);
  expect(again.map((one) => one.key)).toEqual(first.map((one) => one.key));
  const stored = await database
    .select({ shown: messageReactions.shownToRun })
    .from(messageReactions)
    .where(eq(messageReactions.messageId, messageId));
  expect(stored.map((row) => row.shown)).toEqual([null, null]);

  // A reaction put there while the run was going is not among the ones it said.
  await reactions.add({ conversation, messageId, userId: ana, emoji: "🎉" });
  await reactions.markTold(
    first.map((one) => one.key),
    "run-1",
  );

  // Said, and not said again; the late one is next, and only it.
  const next = await reactions.unsaid(conversation, words);
  expect(next.map((one) => one.emoji)).toEqual(["🎉"]);
  const marked = await database
    .select({
      emoji: messageReactions.emoji,
      shown: messageReactions.shownToRun,
    })
    .from(messageReactions)
    .where(eq(messageReactions.messageId, messageId));
  expect(
    Object.fromEntries(marked.map((row) => [row.emoji, row.shown])),
  ).toEqual({ "🔥": "run-1", "👍": "run-1", "🎉": null });

  // A mark names its rows and nothing else, and a row already told keeps the turn that told it.
  await reactions.markTold(
    [...first, ...next].map((one) => one.key),
    "run-2",
  );
  const final = await database
    .select({
      emoji: messageReactions.emoji,
      shown: messageReactions.shownToRun,
    })
    .from(messageReactions)
    .where(eq(messageReactions.messageId, messageId));
  expect(
    Object.fromEntries(final.map((row) => [row.emoji, row.shown])),
  ).toEqual({ "🔥": "run-1", "👍": "run-1", "🎉": "run-2" });
  expect(await reactions.unsaid(conversation, words)).toEqual([]);
});

test("a reaction on another conversation is not reported, and a Bot's own never is", async () => {
  const ana = await person("Ana");
  const ours = { kind: "thread" as const, threadId: `${prefix}-ours` };
  const theirs = { kind: "thread" as const, threadId: `${prefix}-theirs` };
  await reactions.add({
    conversation: theirs,
    messageId: `${prefix}-m1`,
    userId: ana,
    emoji: "👍",
  });
  await reactions.add({
    conversation: ours,
    messageId: `${prefix}-m2`,
    userId: ana,
    emoji: "❤️",
  });

  const said = await reactions.unsaid(ours, () => "oi");
  expect(said.map((one) => one.emoji)).toEqual(["❤️"]);
});

/*
 * WHAT A PROMPT CAN CARRY. A conversation can hold hundreds of reactions and the note is read by a
 * model on every turn that has something to say, so it lists the latest twenty and counts the rest.
 */
test("the note says each reaction on a line, the latest twenty at most, and how many it left out", () => {
  const one = (n: number): UnsaidReaction => ({
    key: `k${n}`,
    emoji: "🔥",
    person: n % 2 === 0 ? "Ana" : null,
    said: n % 3 === 0 ? "" : `mensagem ${n}`,
  });
  expect(reactionSentence([])).toBeNull();

  const few = reactionSentence([one(1), one(2), one(3)]);
  expect(few).toBe(
    [
      "Since your last turn, in this conversation:",
      'Somebody reacted 🔥 to "mensagem 1"',
      'Ana reacted 🔥 to "mensagem 2"',
      "Somebody reacted 🔥",
    ].join("\n"),
  );

  const many = reactionSentence(
    Array.from({ length: 25 }, (_, n) => one(n + 1)),
  );
  const lines = (many ?? "").split("\n");
  // The header, the count of what was left out, and the latest twenty.
  expect(lines).toHaveLength(22);
  expect(lines[1]).toBe("(5 earlier reactions are not listed)");
  expect(lines.at(-1)).toContain("mensagem 25");
  expect(many).not.toContain('mensagem 5"');
});

test("the words of a message are looked up for the latest twenty reactions only", async () => {
  const ana = await person("Ana");
  const conversation = { kind: "thread" as const, threadId: `${prefix}-many` };
  for (let n = 0; n < 25; n += 1)
    await reactions.add({
      conversation,
      messageId: `${prefix}-many-${n}`,
      userId: ana,
      emoji: "👍",
    });
  const asked: string[] = [];
  const fresh = await reactions.unsaid(conversation, (id) => {
    asked.push(id);
    return `palavras de ${id}`;
  });
  expect(fresh).toHaveLength(25);
  // Twenty reads for twenty sentences; the five older ones are counted and never said.
  expect(asked).toHaveLength(20);
  expect(fresh.slice(0, 5).every((one) => one.said === "")).toBe(true);
  expect(
    fresh.slice(5).every((one) => one.said.startsWith("palavras de")),
  ).toBe(true);
});
