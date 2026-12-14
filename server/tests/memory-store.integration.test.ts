import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { connectAppRefusal } from "@openbot/shared/connect-prompt";
import { and, eq, inArray } from "drizzle-orm";
import { createBotReset } from "../src/agents/lifecycle-reset";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { agentProfiles } from "../src/db/schema/coworker";
import { memorySources, personalMemories } from "../src/db/schema/memory";
import { mcpServers, mcpTools } from "../src/db/schema/plugins";
import { createMemoryIngestion } from "../src/memory/ingestion";
import { createMemoryStore } from "../src/memory/store";
import { memoryTools } from "../src/memory/tools";
import { MemoryNotFoundError, MemoryRefusedError } from "../src/memory/types";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `memory-${randomUUID()}`;
const owner = `${prefix}-owner`;
const other = `${prefix}-other`;
const bot = `${prefix}-bot`;
const otherBot = `${prefix}-other-bot`;
const server = `${prefix}-connector`;
const ref = `${server}/read_documents`;
let vendorText =
  '[{"id":"doc1","text":"Project launch is Tuesday","title":"Roadmap"}]';
let vendorError = false;
/** Thrown by the vendor instead of answering, when set: how a refused call reaches a sync. */
let vendorThrows: Error | null = null;
const calls: { actorId?: string; botId?: string }[] = [];
const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  callVendor: async (connection) => {
    calls.push(connection);
    if (vendorThrows) throw vendorThrows;
    return { text: vendorText, isError: vendorError };
  },
});
const store = createMemoryStore(database);
const ingestion = createMemoryIngestion({ store, plugins });
beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: other, email: `${other}@example.test` },
  ]);
  await database.insert(agents).values([
    { id: bot, name: "Memory Bot", type: "built_in", configuration: {} },
    {
      id: otherBot,
      name: "Other memory Bot",
      type: "remote_ag_ui",
      configuration: {},
    },
  ]);
  await database.insert(agentProfiles).values([
    {
      agentId: bot,
      ownerUserId: owner,
      title: "Memory Bot",
      roleDescription: "Assist",
      avatarSeed: bot,
      visibility: "private",
    },
    {
      agentId: otherBot,
      ownerUserId: other,
      title: "Other Bot",
      roleDescription: "Assist",
      avatarSeed: otherBot,
      visibility: "private",
    },
  ]);
  await database.insert(mcpServers).values({
    id: server,
    title: "Memory connector",
    vendor: "Fixture",
    url: "https://memory.example.test/mcp",
    provenance: "custom",
  });
  await database.insert(mcpTools).values([
    {
      serverId: server,
      name: "read_documents",
      vendorName: "read_documents",
      effect: "read",
      inputSchema: {},
    },
    {
      serverId: server,
      name: "write_document",
      vendorName: "write_document",
      effect: "write",
      inputSchema: {},
    },
  ]);
  await plugins.grant("mcp", ref, bot, owner);
  await plugins.grant("mcp", `${server}/write_document`, bot, owner);
});
afterAll(async () => {
  await database.delete(users).where(inArray(users.id, [owner, other]));
  await database.delete(agents).where(inArray(agents.id, [bot, otherBot]));
  await database.delete(mcpServers).where(eq(mcpServers.id, server));
  await database.$client.close();
});
async function source() {
  vendorError = false;
  vendorText =
    '[{"id":"doc1","text":"Project launch is Tuesday","title":"Roadmap"}]';
  return (
    await ingestion.createSource(owner, {
      agentId: bot,
      toolRef: ref,
      title: "Project files",
      args: {},
    })
  ).source;
}
test("a store with no Intelligence keeps memory only in its own tables (#547)", async () => {
  const fact = await store.create(owner, { content: "Kept here only" });
  expect(fact.intelligenceMemoryId).toBeNull();
  expect(fact.intelligenceDigest).toBeNull();
  expect(await store.mirrorPending()).toBe(0);
  expect((await store.list(owner)).some((row) => row.id === fact.id)).toBe(
    true,
  );
  await store.remove(owner, fact.id);
  expect((await store.list(owner)).some((row) => row.id === fact.id)).toBe(
    false,
  );
});
test("facts are owner scoped on list, edit and delete", async () => {
  const fact = await store.create(owner, { content: "Private preference" });
  expect((await store.list(other)).some((row) => row.id === fact.id)).toBe(
    false,
  );
  await expect(
    store.update(other, fact.id, { content: "stolen" }),
  ).rejects.toBeInstanceOf(MemoryNotFoundError);
  await expect(store.remove(other, fact.id)).rejects.toBeInstanceOf(
    MemoryNotFoundError,
  );
});
test("manual edit and disable change the next selected context", async () => {
  const fact = await store.create(owner, { content: "Rare first fact" });
  await store.update(owner, fact.id, { content: "Rare revised fact" });
  expect(await ingestion.contextFor(owner, bot)).toContain("Rare revised fact");
  await store.update(owner, fact.id, { enabled: false });
  expect(await ingestion.contextFor(owner, bot)).not.toContain(
    "Rare revised fact",
  );
});
test("forget removes manual facts immediately", async () => {
  const fact = await store.create(owner, { content: "Forgotten unique fact" });
  await store.remove(owner, fact.id);
  expect(await ingestion.contextFor(owner, bot)).not.toContain(
    "Forgotten unique fact",
  );
});
test("opted-in connector uses actual plugin authority and execution", async () => {
  const value = await source();
  expect(calls.at(-1)?.actorId).toBe(owner);
  expect(calls.at(-1)?.botId).toBe(bot);
  expect(value.syncStatus).toBe("succeeded");
  expect(await ingestion.contextFor(owner, bot)).toContain(
    "Project launch is Tuesday",
  );
  expect(await ingestion.contextFor(other, otherBot)).not.toContain(
    "Project launch is Tuesday",
  );
});
test("changed connector content updates the same row without duplicates", async () => {
  const value = await source();
  const before = (await store.list(owner)).find(
    (row) => row.sourceId === value.id,
  );
  vendorText =
    '[{"id":"doc1","text":"Project launch moved to Friday","title":"Roadmap"}]';
  await ingestion.sync(owner, value.id);
  const rows = (await store.list(owner)).filter(
    (row) => row.sourceId === value.id,
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.id).toBe(before?.id);
  expect(rows[0]?.content).toContain("Friday");
});
test("disabled source is absent even while its imported facts remain stored", async () => {
  const value = await source();
  await store.setSourceEnabled(owner, value.id, false);
  expect(
    (await ingestion.recall(owner, bot)).some(
      (row) => row.sourceId === value.id,
    ),
  ).toBe(false);
});
test("deleted imported fact cannot resurrect during the next sync", async () => {
  const value = await source();
  const fact = (await store.list(owner)).find(
    (row) => row.sourceId === value.id,
  );
  if (!fact) throw new Error("Expected imported memory.");
  await store.remove(owner, fact.id);
  vendorText = '[{"id":"doc1","text":"Updated deleted fact"}]';
  await ingestion.sync(owner, value.id);
  expect((await store.list(owner)).some((row) => row.id === fact.id)).toBe(
    false,
  );
});
test("a person's edit survives later connector changes", async () => {
  const value = await source();
  const fact = (await store.list(owner)).find(
    (row) => row.sourceId === value.id,
  );
  if (!fact) throw new Error("Expected imported memory.");
  await store.update(owner, fact.id, { content: "My corrected roadmap" });
  vendorText = '[{"id":"doc1","text":"Vendor changed roadmap"}]';
  await ingestion.sync(owner, value.id);
  expect(
    (await store.list(owner)).find((row) => row.id === fact.id)?.content,
  ).toBe("My corrected roadmap");
});
test("write tools and another person's Bot cannot become ambient sources", async () => {
  await expect(
    ingestion.createSource(owner, {
      agentId: bot,
      toolRef: `${server}/write_document`,
      title: "unsafe",
      args: {},
    }),
  ).rejects.toBeInstanceOf(MemoryRefusedError);
  await expect(
    ingestion.createSource(owner, {
      agentId: otherBot,
      toolRef: ref,
      title: "stolen",
      args: {},
    }),
  ).rejects.toBeInstanceOf(MemoryRefusedError);
});
test("revoked grants immediately remove retrieval and expose source error", async () => {
  const value = await source();
  await plugins.revoke("mcp", ref, bot, owner);
  expect(
    (await ingestion.recall(owner, bot)).some(
      (row) => row.sourceId === value.id,
    ),
  ).toBe(false);
  expect((await store.getSource(owner, value.id)).syncError).toContain(
    "no longer has access",
  );
  await plugins.grant("mcp", ref, bot, owner);
});
test("vendor failure hides stale source facts and records a visible error", async () => {
  const value = await source();
  vendorError = true;
  await expect(ingestion.sync(owner, value.id)).rejects.toBeInstanceOf(
    MemoryRefusedError,
  );
  expect(
    (await ingestion.recall(owner, bot)).some(
      (row) => row.sourceId === value.id,
    ),
  ).toBe(false);
  expect((await store.getSource(owner, value.id)).syncStatus).toBe("error");
  vendorError = false;
});
test("a refusal carrying an app card is said for the sources page, not stored raw", async () => {
  const value = await source();
  vendorThrows = new PluginRefusedError(
    connectAppRefusal({
      serverId: server,
      title: "Docs",
      message:
        "Your Docs account is no longer connected at the vendor. Reconnect it and ask again.",
      reason: "reconnect",
    }),
    null,
  );
  try {
    await expect(ingestion.sync(owner, value.id)).rejects.toBeInstanceOf(
      PluginRefusedError,
    );
    const { syncError } = await store.getSource(owner, value.id);
    expect(syncError).toBe(
      "Your Docs account needs reconnecting. Reconnect it under Connections, then sync again.",
    );
    expect(syncError).not.toContain("[connect-app]");
  } finally {
    vendorThrows = null;
  }
});
test("source leases prevent competing connector calls", async () => {
  const value = await source();
  const results = await Promise.all([
    store.claimSync(owner, value.id),
    store.claimSync(owner, value.id),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  await store.failSync(owner, value.id, "Test lease released");
});
test("removing a source deletes its imported records", async () => {
  const value = await source();
  await store.removeSource(owner, value.id);
  expect(
    await database
      .select()
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, owner),
          eq(personalMemories.sourceId, value.id),
        ),
      ),
  ).toHaveLength(0);
});
test("a resync of a healthy source keeps its facts in recall while it runs", async () => {
  const value = await source();
  expect(await store.claimSync(owner, value.id)).not.toBeNull();
  expect(
    (await ingestion.recall(owner, bot)).some(
      (row) => row.sourceId === value.id,
    ),
  ).toBe(true);
  // A source whose last sync failed stays hidden while it retries, as above.
  await store.failSync(owner, value.id, "Vendor unavailable");
  await database
    .update(memorySources)
    .set({ nextSyncAt: new Date(0) })
    .where(eq(memorySources.id, value.id));
  expect(await store.claimSync(owner, value.id)).not.toBeNull();
  expect(
    (await ingestion.recall(owner, bot)).some(
      (row) => row.sourceId === value.id,
    ),
  ).toBe(false);
  await store.failSync(owner, value.id, "Test lease released");
});
test("recall reaches this Bot's memories however many other Bots' are newer", async () => {
  const mine = randomUUID();
  await database.insert(personalMemories).values({
    id: mine,
    ownerUserId: owner,
    content: "The quarterly review is in the Lisbon office",
    provenance: "Read from Docs",
    formedBy: "bot",
    formedByAgentId: bot,
  });
  // Six hundred newer memories formed by another Bot for the same person.
  await database.insert(personalMemories).values(
    Array.from({ length: 600 }, (_, index) => ({
      id: randomUUID(),
      ownerUserId: owner,
      content: `Other Bot fact ${index}`,
      provenance: "Read elsewhere",
      formedBy: "bot" as const,
      formedByAgentId: otherBot,
      updatedAt: new Date(Date.now() + 60_000 + index),
    })),
  );
  try {
    const found = await ingestion.recall(owner, bot, "lisbon");
    expect(found.map((row) => row.id)).toEqual([mine]);
  } finally {
    await database
      .delete(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, owner),
          inArray(personalMemories.formedByAgentId, [bot, otherBot]),
        ),
      );
  }
});
test("the same fact formed at once by two runs is stored once", async () => {
  const content = `Concurrent fact ${randomUUID()}`;
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      store.formMemory(owner, {
        agentId: bot,
        content,
        sourceApp: "Docs",
        sourceRef: ref,
      }),
    ),
  );
  const rows = await database
    .select({ id: personalMemories.id })
    .from(personalMemories)
    .where(
      and(
        eq(personalMemories.ownerUserId, owner),
        eq(personalMemories.content, content),
      ),
    );
  expect(rows).toHaveLength(1);
  expect(new Set(results.map((result) => result.id)).size).toBe(1);
  expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
});

test("the same fact formed by two Bots is kept for each, and each recalls only its own", async () => {
  const content = `Two-Bot fact ${randomUUID()}`;
  try {
    const first = await store.formMemory(owner, {
      agentId: bot,
      content,
      sourceApp: "Docs",
    });
    const second = await store.formMemory(owner, {
      agentId: otherBot,
      content,
      sourceApp: "Docs",
    });
    expect(first.duplicate).toBe(false);
    expect(second).toMatchObject({ duplicate: false, forgotten: false });
    expect(second.id).not.toBe(first.id);
    // The same Bot forming it again is still a duplicate of its own row.
    expect(
      await store.formMemory(owner, {
        agentId: otherBot,
        content,
        sourceApp: "Docs",
      }),
    ).toEqual({
      id: second.id,
      duplicate: true,
      forgotten: false,
      reviewState: "confirmed",
    });
    const term = content.slice(-12);
    expect(
      (await ingestion.recall(owner, bot, term)).map((row) => row.id),
    ).toEqual([first.id]);
    expect(
      (await ingestion.recall(owner, otherBot, term)).map((row) => row.id),
    ).toEqual([second.id]);
  } finally {
    await database
      .delete(personalMemories)
      .where(eq(personalMemories.content, content));
  }
});

test("a fact the person forgot from one Bot is not formed again by another", async () => {
  const content = `Forgotten fact ${randomUUID()}`;
  const later = `Forgotten later ${randomUUID()}`;
  const formed: string[] = [];
  const form = async (agentId: string, text: string) => {
    const result = await store.formMemory(owner, {
      agentId,
      content: text,
      sourceApp: "Docs",
    });
    formed.push(result.id);
    return result;
  };
  try {
    const first = await form(bot, content);
    await store.remove(owner, first.id);
    expect(await form(otherBot, content)).toEqual({
      id: first.id,
      duplicate: true,
      forgotten: true,
      reviewState: "confirmed",
    });
    // Also when the other Bot had already formed it before the person forgot the first copy.
    const mine = await form(bot, later);
    await form(otherBot, later);
    await store.remove(owner, mine.id);
    expect(await form(otherBot, later)).toEqual({
      id: mine.id,
      duplicate: true,
      forgotten: true,
      reviewState: "confirmed",
    });
  } finally {
    // A forgotten row keeps no content, so it is found by id.
    await database
      .delete(personalMemories)
      .where(inArray(personalMemories.id, formed));
  }
});

test("resetting one Bot leaves another Bot's copy of the same fact", async () => {
  const content = `Reset fact ${randomUUID()}`;
  const reset = createBotReset({ database, softDeleteChannel: async () => {} });
  try {
    await store.formMemory(owner, { agentId: bot, content, sourceApp: "Docs" });
    const kept = await store.formMemory(owner, {
      agentId: otherBot,
      content,
      sourceApp: "Docs",
    });
    await reset.execute({ id: owner, role: "user" }, bot);
    const rows = await database
      .select({
        id: personalMemories.id,
        agentId: personalMemories.formedByAgentId,
      })
      .from(personalMemories)
      .where(eq(personalMemories.content, content));
    expect(rows).toEqual([{ id: kept.id, agentId: otherBot }]);
  } finally {
    await database
      .delete(personalMemories)
      .where(eq(personalMemories.content, content));
  }
});

test("an observed memory is written at once, and the admin policy can make it wait", async () => {
  const direct = `Direct fact ${randomUUID()}`;
  const waiting = `Waiting fact ${randomUUID()}`;
  const person = `${prefix}-approval`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    const formed = await store.formMemory(person, {
      agentId: bot,
      content: direct,
      sourceApp: "Docs",
    });
    expect(formed.reviewState).toBe("confirmed");

    const reviewed = createMemoryStore(database, {
      requiresApproval: () => true,
    });
    const pending = await reviewed.formMemory(person, {
      agentId: bot,
      content: waiting,
      sourceApp: "Docs",
    });
    expect(pending.reviewState).toBe("unreviewed");

    // An explicit "remember this" is the person's own act and never waits for review.
    const explicit = await reviewed.create(person, {
      content: "I prefer mornings.",
    });
    expect(explicit.reviewState).toBe("confirmed");
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("the limit refuses a new memory and reports how close the person is", async () => {
  const person = `${prefix}-limit`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  const limited = createMemoryStore(database, { limit: 2 });
  try {
    await limited.formMemory(person, {
      agentId: bot,
      content: "First",
      sourceApp: "Docs",
    });
    expect(await limited.usage(person)).toMatchObject({
      count: 1,
      limit: 2,
      nearLimit: true,
      agentLimit: 250,
    });
    expect((await limited.usage(person)).byAgent).toMatchObject([
      { agentId: bot, count: 1, limit: 250, label: "1 de 250" },
    ]);
    await limited.formMemory(person, {
      agentId: bot,
      content: "Second",
      sourceApp: "Docs",
    });
    await expect(
      limited.formMemory(person, {
        agentId: bot,
        content: "Third",
        sourceApp: "Docs",
      }),
    ).rejects.toThrow("Memory is full (2)");
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("the default person limit lets a seeded 537-row account save the 538th", async () => {
  const person = `${prefix}-limit-537`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    await database.insert(personalMemories).values(
      Array.from({ length: 537 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: person,
        content: `Seeded fact ${index}`,
        provenance: "Seed",
        reviewState: "confirmed" as const,
      })),
    );
    expect(await store.usage(person)).toMatchObject({
      count: 537,
      limit: 2000,
      nearLimit: false,
      agentLimit: 250,
    });
    expect((await store.usage(person)).byAgent).toEqual([]);

    const saved = await store.create(person, { content: "The 538th fact" });
    expect(saved.content).toBe("The 538th fact");
    expect((await store.usage(person)).count).toBe(538);
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("the list returns every live memory, not a fixed 500-row window", async () => {
  const person = `${prefix}-list-501`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    await database.insert(personalMemories).values(
      Array.from({ length: 501 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: person,
        content: `Listed fact ${index}`,
        provenance: "Seed",
        reviewState: "confirmed" as const,
        formedBy: "bot" as const,
        formedByAgentId: bot,
      })),
    );
    // The screen used to stop at 500, so a 542-row import lost 42 without saying so (#326).
    expect((await store.list(person)).length).toBe(501);
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("the per-agent limit refuses the 251st for that Bot and leaves another Bot free", async () => {
  const person = `${prefix}-limit-agent`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    await database.insert(personalMemories).values(
      Array.from({ length: 250 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: person,
        content: `Seeded Bot fact ${index}`,
        provenance: "Seed",
        reviewState: "confirmed" as const,
        formedBy: "bot" as const,
        formedByAgentId: bot,
      })),
    );

    const limited = createMemoryStore(database);
    await expect(
      limited.formMemory(person, {
        agentId: bot,
        content: "The 251st fact",
        sourceApp: "Docs",
      }),
    ).rejects.toThrow("This Bot's memory is full (250)");

    /* The Bot gets the sentence back as a refusal, not an empty result or a silent drop. */
    const tools = memoryTools({
      store: limited,
      ingestion: { recall: async () => [] } as never,
      ownerUserId: person,
      agentId: bot,
    });
    const tool = tools.find(
      (candidate) => candidate.name === "save_observed_memory",
    );
    const answer = String(
      await tool!.execute({
        content: "The 251st fact",
        sourceApp: "Docs",
      }),
    );
    expect(answer.startsWith("Refused.")).toBe(true);
    expect(answer).toContain("This Bot's memory is full (250)");
    expect(answer).toContain("Nothing was deleted");

    const other = await limited.formMemory(person, {
      agentId: otherBot,
      content: "Another Bot's fact",
      sourceApp: "Docs",
    });
    expect(other.duplicate).toBe(false);
    expect((await limited.usage(person)).count).toBe(251);
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("the memory limits are read from the environment at construction", async () => {
  const previousLimit = process.env.OPENBOT_MEMORY_LIMIT;
  const previousAgentLimit = process.env.OPENBOT_MEMORY_AGENT_LIMIT;
  const person = `${prefix}-limit-env`;
  const personForAgent = `${prefix}-limit-env-agent`;
  await database.insert(users).values([
    { id: person, email: `${person}@example.test` },
    { id: personForAgent, email: `${personForAgent}@example.test` },
  ]);
  try {
    process.env.OPENBOT_MEMORY_LIMIT = "3";
    process.env.OPENBOT_MEMORY_AGENT_LIMIT = "1";
    const envStore = createMemoryStore(database);
    expect((await envStore.usage(person)).limit).toBe(3);
    await envStore.create(person, { content: "First" });
    await envStore.create(person, { content: "Second" });
    await envStore.create(person, { content: "Third" });
    await expect(
      envStore.create(person, { content: "Fourth" }),
    ).rejects.toThrow("Memory is full (3)");

    await database.insert(personalMemories).values({
      id: randomUUID(),
      ownerUserId: personForAgent,
      content: "Seeded Bot fact at the env limit",
      provenance: "Seed",
      reviewState: "confirmed",
      formedBy: "bot",
      formedByAgentId: bot,
    });
    await expect(
      envStore.formMemory(personForAgent, {
        agentId: bot,
        content: "Second Bot fact",
        sourceApp: "Docs",
      }),
    ).rejects.toThrow("This Bot's memory is full (1)");
    const other = await envStore.formMemory(personForAgent, {
      agentId: otherBot,
      content: "Another Bot's fact",
      sourceApp: "Docs",
    });
    expect(other.duplicate).toBe(false);
  } finally {
    if (previousLimit === undefined) delete process.env.OPENBOT_MEMORY_LIMIT;
    else process.env.OPENBOT_MEMORY_LIMIT = previousLimit;
    if (previousAgentLimit === undefined)
      delete process.env.OPENBOT_MEMORY_AGENT_LIMIT;
    else process.env.OPENBOT_MEMORY_AGENT_LIMIT = previousAgentLimit;
    await database
      .delete(users)
      .where(inArray(users.id, [person, personForAgent]));
  }
});

test("the observed-memory tool answers the Undo the conversation draws", async () => {
  const content = `Undoable fact ${randomUUID()}`;
  const tools = memoryTools({
    store,
    ingestion: { recall: async () => [] } as never,
    ownerUserId: owner,
    agentId: bot,
  });
  const tool = tools.find(
    (candidate) => candidate.name === "save_observed_memory",
  );
  expect(tool).toBeDefined();
  try {
    const result = JSON.parse(
      String(
        await tool!.execute({
          content,
          sourceApp: "Docs",
        }),
      ),
    ) as {
      id: string;
      reviewState: string;
      undo: { method: string; path: string } | null;
    };
    expect(result.reviewState).toBe("confirmed");
    expect(result.undo).toEqual({
      method: "DELETE",
      path: `/api/memory/${result.id}`,
    });
  } finally {
    await database
      .delete(personalMemories)
      .where(eq(personalMemories.content, content));
  }
});

test("bilingual Postgres full-text search matches 'relatórios da semana' to 'relatório semanal' and 'weekly reports' to 'weekly report'", async () => {
  const person = `${prefix}-fts-bilingual`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    const pt = await store.formMemory(person, {
      agentId: bot,
      content: "O envio do relatório semanal acontece às sextas-feiras",
      sourceApp: "Docs",
    });
    const en = await store.formMemory(person, {
      agentId: bot,
      content: "Publish the weekly report for the operations team",
      sourceApp: "Docs",
    });
    await store.formMemory(person, {
      agentId: bot,
      content: "Prefere reuniões curtas no período da tarde",
      sourceApp: "Docs",
    });

    const recalledPt = await ingestion.recall(
      person,
      bot,
      "relatórios da semana",
    );
    expect(recalledPt.map((row) => row.id)).toEqual([pt.id]);

    const recalledEn = await ingestion.recall(person, bot, "weekly reports");
    expect(recalledEn.map((row) => row.id)).toEqual([en.id]);
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("Portuguese stems that only share a prefix still match: 'semana' finds 'planejamento semanal'", async () => {
  // The Portuguese Snowball stems "semana" to "seman" and "semanal" to "semanal"; only a prefix
  // match on the asked stem joins them (#747).
  const person = `${prefix}-fts-prefix`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    const weekly = await store.formMemory(person, {
      agentId: bot,
      content: "O planejamento semanal da equipe fica na pasta Operação",
      sourceApp: "Docs",
    });
    await store.formMemory(person, {
      agentId: bot,
      content: "Prefere reuniões curtas no período da tarde",
      sourceApp: "Docs",
    });

    const recalled = await ingestion.recall(person, bot, "semana");
    expect(recalled.map((row) => row.id)).toEqual([weekly.id]);
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("250 memories where the relevant one is the oldest: it enters the turn context when the subject appears", async () => {
  const person = `${prefix}-oldest-250`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    const baseTime = new Date("2026-01-01T00:00:00Z").getTime();
    await database.insert(personalMemories).values(
      Array.from({ length: 250 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: person,
        content:
          index === 0
            ? "O banco de homologação do projeto Orion roda na porta 6543"
            : `Nota operacional rotineira número ${index} sobre almoxarifado`,
        provenance: "Docs",
        essential: false,
        reviewState: "confirmed" as const,
        formedBy: "bot" as const,
        formedByAgentId: bot,
        createdAt: new Date(baseTime + index * 60_000),
        updatedAt: new Date(baseTime + index * 60_000),
      })),
    );

    const turnContext = await ingestion.contextFor(
      person,
      bot,
      "Qual é a porta do banco de homologação do projeto Orion?",
    );
    expect(turnContext).toContain("porta 6543");
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("essential memories always enter turn context and never exceed the ~8 KB ceiling", async () => {
  const person = `${prefix}-essential-cap`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  try {
    await database.insert(personalMemories).values(
      Array.from({ length: 40 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: person,
        content: `Regra essencial ${index}: ${"manter formato objetivo nas respostas diárias ".repeat(12)}`,
        provenance: "person",
        essential: true,
        reviewState: "confirmed" as const,
        formedBy: "person" as const,
      })),
    );

    const turnContext = await ingestion.contextFor(
      person,
      bot,
      "Assunto qualquer sem relação com as memórias consultáveis",
    );
    expect(turnContext.length).toBeGreaterThan(0);
    expect(turnContext.length).toBeLessThanOrEqual(8_000);
    expect(Buffer.byteLength(turnContext, "utf8")).toBeLessThanOrEqual(8_000);
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("the 251st memory is merged into a similar one of the same Bot and stays idempotent", async () => {
  const person = `${prefix}-merge-251`;
  await database
    .insert(users)
    .values({ id: person, email: `${person}@example.test` });
  const targetId = randomUUID();
  try {
    const baseTime = new Date("2026-01-01T00:00:00Z").getTime();
    await database.insert(personalMemories).values(
      Array.from({ length: 250 }, (_, index) => ({
        id: index === 15 ? targetId : randomUUID(),
        ownerUserId: person,
        content:
          index === 15
            ? "Relatório semanal de vendas da Acme é enviado toda sexta-feira às 16h"
            : `Seeded Bot fact ${index}`,
        provenance: "Slack, observed 2026-01-01T00:00:00.000Z",
        essential: false,
        reviewState: "confirmed" as const,
        formedBy: "bot" as const,
        formedByAgentId: bot,
        updatedAt: new Date(baseTime + index * 60_000),
      })),
    );

    const merged = await store.formMemory(person, {
      agentId: bot,
      content:
        "Relatório semanal de vendas da Acme deve incluir margem líquida por região",
      sourceApp: "Docs",
    });
    expect(merged).toMatchObject({
      id: targetId,
      duplicate: false,
      merged: true,
      forgotten: false,
    });
    expect((await store.usage(person)).count).toBe(250);

    const updated = (await store.list(person)).find(
      (row) => row.id === targetId,
    );
    expect(updated?.content).toContain("enviado toda sexta-feira às 16h");
    expect(updated?.content).toContain(
      "deve incluir margem líquida por região",
    );
    expect(updated?.provenance).toContain("Slack");
    expect(updated?.provenance).toContain("Docs");

    const again = await store.formMemory(person, {
      agentId: bot,
      content:
        "Relatório semanal de vendas da Acme deve incluir margem líquida por região",
      sourceApp: "Docs",
    });
    expect(again).toMatchObject({
      id: targetId,
      duplicate: true,
      merged: true,
    });
  } finally {
    await database.delete(users).where(eq(users.id, person));
  }
});

test("migration 0157_memory_tiers_and_search.sql runs twice without error", async () => {
  const { readFileSync } = await import("node:fs");
  const { sql } = await import("drizzle-orm");
  const migrationSql = readFileSync(
    new URL("../drizzle/0157_memory_tiers_and_search.sql", import.meta.url),
    "utf8",
  );
  const statements = migrationSql
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);

  for (let pass = 0; pass < 2; pass += 1) {
    for (const statement of statements) {
      await database.execute(sql.raw(statement));
    }
  }
});
