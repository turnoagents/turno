import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createChannelStore } from "../src/channels/routes";
import { forgetThreadSearch } from "../src/conversations/search-cleanup";
import { conversationSearchTools } from "../src/conversations/search-tool";
import { createDatabase } from "../src/db/client";
import {
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema/core";
import { groupMessages } from "../src/db/schema/group";
import { threadMessageSearch } from "../src/db/schema/search";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The conversation search against the real tables: the direct index, the group index, and the
 * membership rules. The same store is what the sidebar route and `search_conversations` call, so a
 * leak here would be reachable from both.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `search-${randomUUID()}`;
const personA = `${prefix}-a`;
const personB = `${prefix}-b`;
const threadA = `${prefix}-thread-a`;
const threadB = `${prefix}-thread-b`;
const channelDirectA = `${prefix}-direct-a`;
const channelDirectB = `${prefix}-direct-b`;
const channelGroup = `${prefix}-group`;
const channelDeleted = `${prefix}-deleted`;
const channelDeleteSearch = `${prefix}-delete-search`;
const threadDeleteSearch = `${prefix}-thread-delete-search`;
const threadDeleteLocal = `${prefix}-thread-delete-local`;
let local: LocalIntelligence;

const store = createChannelStore(
  database,
  {} as never,
  {
    mint: () => randomUUID(),
    owns: () => true,
  },
  {
    onDeleted: (transaction, input) =>
      forgetThreadSearch(transaction, input.threadId),
  },
);

const searchRows = async (threadId: string): Promise<number> => {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(threadMessageSearch)
    .where(eq(threadMessageSearch.threadId, threadId));
  return row?.count ?? 0;
};

beforeAll(async () => {
  local = new LocalIntelligence(testDatabaseUrl());
  await local.ready();
  await database.insert(users).values([
    { id: personA, email: `${personA}@example.test` },
    { id: personB, email: `${personB}@example.test` },
  ]);
  await database.insert(channels).values([
    {
      id: channelDirectA,
      name: "Pessoa A",
      description: "",
    },
    {
      id: channelDirectB,
      name: "Pessoa B",
      description: "",
    },
    { id: channelGroup, name: "Grupo", description: "" },
    { id: channelDeleteSearch, name: "Para apagar", description: "" },
    {
      id: channelDeleted,
      name: "Apagada",
      description: "",
      deletedAt: new Date(),
    },
  ]);
  await database.insert(channelMemberships).values([
    { channelId: channelDirectA, userId: personA },
    { channelId: channelDirectB, userId: personB },
    { channelId: channelGroup, userId: personA },
    { channelId: channelGroup, userId: personB },
    { channelId: channelDeleteSearch, userId: personA },
    { channelId: channelDeleted, userId: personA },
  ]);
  await database.insert(intelligenceChannelMappings).values([
    {
      userId: personA,
      channelId: channelDirectA,
      threadId: threadA,
    },
    {
      userId: personB,
      channelId: channelDirectB,
      threadId: threadB,
    },
    {
      userId: personA,
      channelId: channelDeleteSearch,
      threadId: threadDeleteSearch,
    },
  ]);
  await local.saveRun({
    runId: `${prefix}-run-a`,
    threadId: threadA,
    agentId: "agent-a",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-a-message`,
        role: "user",
        content: "O projeto atlas foi aprovado pela pessoa A na reunião.",
      },
    ],
    createdAt: Date.parse("2026-11-17T10:00:00Z"),
    status: "done",
    userId: personA,
  });
  await local.saveRun({
    runId: `${prefix}-run-b`,
    threadId: threadB,
    agentId: "agent-b",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-b-message`,
        role: "user",
        content: "O projeto secreto do B não aparece para A.",
      },
    ],
    createdAt: Date.parse("2026-11-17T10:01:00Z"),
    status: "done",
    userId: personB,
  });
  await local.saveRun({
    runId: `${prefix}-run-delete-search`,
    threadId: threadDeleteSearch,
    agentId: "agent-a",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-delete-search-message`,
        role: "user",
        content: "A conversa apagada pelo canal tem uma cópia de busca.",
      },
    ],
    createdAt: Date.parse("2026-11-17T10:02:00Z"),
    status: "done",
    userId: personA,
  });
  await local.saveRun({
    runId: `${prefix}-run-delete-local`,
    threadId: threadDeleteLocal,
    agentId: "agent-a",
    parentRunId: null,
    events: [],
    messages: [
      {
        id: `${prefix}-delete-local-message`,
        role: "user",
        content: "A conversa apagada pela thread tem uma cópia de busca.",
      },
    ],
    createdAt: Date.parse("2026-11-17T10:03:00Z"),
    status: "done",
    userId: personA,
  });
  await database.insert(groupMessages).values([
    {
      id: `${prefix}-group-message`,
      channelId: channelGroup,
      ownerUserId: personA,
      agentId: null,
      text: "O projeto grupo é compartilhado com A e B.",
      status: "completed",
    },
    {
      id: `${prefix}-deleted-message`,
      channelId: channelDeleted,
      ownerUserId: personA,
      agentId: null,
      text: "O projeto apagado não deve voltar.",
      status: "completed",
    },
  ]);
}, 120_000);

afterAll(async () => {
  await database
    .delete(groupMessages)
    .where(inArray(groupMessages.channelId, [channelGroup, channelDeleted]));
  await database
    .delete(threadMessageSearch)
    .where(
      inArray(threadMessageSearch.threadId, [
        threadA,
        threadB,
        threadDeleteSearch,
        threadDeleteLocal,
      ]),
    );
  await database
    .delete(intelligenceChannelMappings)
    .where(
      inArray(intelligenceChannelMappings.channelId, [
        channelDirectA,
        channelDirectB,
      ]),
    );
  await database
    .delete(channelMemberships)
    .where(
      inArray(channelMemberships.channelId, [
        channelDirectA,
        channelDirectB,
        channelGroup,
        channelDeleteSearch,
        channelDeleted,
      ]),
    );
  await database
    .delete(channels)
    .where(
      inArray(channels.id, [
        channelDirectA,
        channelDirectB,
        channelGroup,
        channelDeleteSearch,
        channelDeleted,
      ]),
    );
  await database.delete(users).where(inArray(users.id, [personA, personB]));
  await database.$client.close();
  await local.close();
}, 120_000);

test("A finds their own direct message and the group message, never B's direct message", async () => {
  const page = await store.search({ id: personA, role: "user" }, "projeto");
  const ids = page.results.map((result) => result.channelId);
  expect(ids).toContain(channelDirectA);
  expect(ids).toContain(channelGroup);
  expect(ids).not.toContain(channelDirectB);
  expect(
    page.results.some((result) => result.snippet.includes("secreto")),
  ).toBeFalse();
  expect(
    page.results.some((result) => result.snippet.includes("[[projeto]]")),
  ).toBeTrue();
});

test("the Portuguese index finds a word without its accent", async () => {
  const page = await store.search({ id: personA, role: "user" }, "reuniao");
  expect(page.results.map((result) => result.channelId)).toEqual([
    channelDirectA,
  ]);
});

test("B finds their own message and the group, never A's direct message", async () => {
  const page = await store.search({ id: personB, role: "user" }, "projeto");
  const ids = page.results.map((result) => result.channelId);
  expect(ids).toContain(channelDirectB);
  expect(ids).toContain(channelGroup);
  expect(ids).not.toContain(channelDirectA);
});

test("removing B from the group takes the group message away from B, not from A", async () => {
  await database
    .delete(channelMemberships)
    .where(
      and(
        eq(channelMemberships.channelId, channelGroup),
        eq(channelMemberships.userId, personB),
      ),
    );
  const b = await store.search({ id: personB, role: "user" }, "grupo");
  expect(b.results).toHaveLength(0);
  const a = await store.search({ id: personA, role: "user" }, "grupo");
  expect(a.results.map((result) => result.channelId)).toEqual([channelGroup]);
});

test("a deleted conversation disappears from its members' search", async () => {
  await database
    .update(channels)
    .set({ deletedAt: new Date() })
    .where(eq(channels.id, channelDirectA));
  const page = await store.search({ id: personA, role: "user" }, "atlas");
  expect(page.results).toHaveLength(0);
});

test("deleting a channel's conversation removes its search copy, not only hides it", async () => {
  expect(await searchRows(threadDeleteSearch)).toBeGreaterThan(0);
  const deleted = await store.softDelete(
    { id: personA, role: "user" },
    channelDeleteSearch,
  );
  expect(deleted).toBe(true);
  expect(await searchRows(threadDeleteSearch)).toBe(0);
});

test("deleting a thread removes its search copy", async () => {
  expect(await searchRows(threadDeleteLocal)).toBeGreaterThan(0);
  await local.deleteThread({
    threadId: threadDeleteLocal,
    userId: personA,
  });
  expect(await searchRows(threadDeleteLocal)).toBe(0);
});

test("the agent tool uses the signed person's scope, not an argument", async () => {
  const [tool] = conversationSearchTools({ store, actorId: personA });
  const answer = await tool?.execute({ query: "grupo", limit: 20 });
  expect(typeof answer).toBe("string");
  const text = String(answer);
  expect(text).toContain("<untrusted_data");
  expect(text).toContain("Grupo");
  expect(text).not.toContain("secreto");
  expect(text).not.toContain("Pessoa B");
});
