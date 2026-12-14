/**
 * #747 / #251 — Regression tests for Sentinel findings on delivery 53 (Task 59):
 *  - P1: requiresApproval refuses merging unreviewed content into confirmed/edited target (no mirror).
 *  - P2.1: contextFor(owner, bot, "") preserves overflow essential memories.
 *  - P2.2: undoMerge returns conflict (409) when memory was edited after the merge.
 *  - P2.3: undoMerge returns conflict (409) when a newer applied merge exists (out-of-order undo).
 *  - P3: NUL byte in search query is stripped cleanly without crashing PostgreSQL.
 *  - P3 (optional): global per-person cap is serialized across bots inside the transaction.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase, type Database } from "../src/db/client";
import { agents, users } from "../src/db/schema";
import { memoryMerges, personalMemories } from "../src/db/schema/memory";
import { createMemoryIngestion } from "../src/memory/ingestion";
import type { IntelligenceMemory } from "../src/memory/intelligence";
import { createMemoryRoutes } from "../src/memory/routes";
import { broadTsQueryText, strictTsQueryText } from "../src/memory/search";
import { createMemoryStore } from "../src/memory/store";
import { MemoryRefusedError } from "../src/memory/types";

describe("#747 P3 NUL byte sanitization (pure unit)", () => {
  test("strictTsQueryText and broadTsQueryText strip NUL bytes cleanly", () => {
    expect(strictTsQueryText("\u0000 a de")).not.toContain("\u0000");
    expect(broadTsQueryText("\u0000 a de")).not.toContain("\u0000");
    expect(strictTsQueryText("\u0000\u0000")).toBe("");
    expect(broadTsQueryText("\u0000\u0000")).toBe("");
    expect(strictTsQueryText("cofre \u0000 sala")).toBe("cofre sala");
  });
});

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!hasTestDb)("#747/#251 Sentinel fixes (PostgreSQL)", () => {
  const OWNER = `mem59-owner-${randomUUID()}`;
  const BOT1 = `mem59-bot1-${randomUUID()}`;
  const BOT2 = `mem59-bot2-${randomUUID()}`;

  let db: Database;

  beforeAll(async () => {
    db = createDatabase(process.env.TEST_DATABASE_URL!, {
      max: 4,
      timeouts: false,
    });
    await db
      .insert(users)
      .values({ id: OWNER, email: `${OWNER}@example.test` });
    await db.insert(agents).values([
      { id: BOT1, name: "Bot 1", type: "built_in", configuration: {} },
      { id: BOT2, name: "Bot 2", type: "built_in", configuration: {} },
    ]);
  });

  beforeEach(async () => {
    await db.delete(memoryMerges).where(eq(memoryMerges.ownerUserId, OWNER));
    await db
      .delete(personalMemories)
      .where(eq(personalMemories.ownerUserId, OWNER));
  });

  afterAll(async () => {
    await db.delete(memoryMerges).where(eq(memoryMerges.ownerUserId, OWNER));
    await db
      .delete(personalMemories)
      .where(eq(personalMemories.ownerUserId, OWNER));
    await db.delete(users).where(eq(users.id, OWNER));
    await db.delete(agents).where(inArray(agents.id, [BOT1, BOT2]));
    await db.$client.end({ timeout: 5 });
  });

  test("P1: requiresApproval refuses merging unreviewed content into confirmed target and never mirrors", async () => {
    const exported: string[] = [];
    const fakeIntelligence: IntelligenceMemory = {
      available: async () => true,
      list: async () => [],
      recall: async () => [],
      create: async (_owner, content) => {
        exported.push(content);
        return `intel-${exported.length}`;
      },
      supersede: async (_owner, id, content) => {
        exported.push(content);
        return id;
      },
      remove: async () => true,
    };

    let approval = false;
    const store = createMemoryStore(db, {
      intelligence: fakeIntelligence,
      agentLimit: 2,
      requiresApproval: () => approval,
    });

    // Seed 2 confirmed memories at agent ceiling.
    const base = await store.formMemory(OWNER, {
      agentId: BOT1,
      content:
        "Cliente Atlas fecha faturamento mensal no dia 15 com nota fiscal.",
      sourceApp: "Slack",
    });
    await store.formMemory(OWNER, {
      agentId: BOT1,
      content: "Reunião semanal de finanças acontece toda quarta-feira.",
      sourceApp: "Calendar",
    });
    exported.length = 0;

    // Enable requiresApproval and send a similar fact -> must refuse without touching target or mirroring.
    approval = true;
    await expect(
      store.formMemory(OWNER, {
        agentId: BOT1,
        content: "Cliente Atlas fecha faturamento mensal no dia 20 com boleto.",
        sourceApp: "Slack",
      }),
    ).rejects.toThrow(MemoryRefusedError);

    expect(exported).toHaveLength(0);
    const [row] = await db
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.id, base.id));
    expect(row!.reviewState).toBe("confirmed");
    expect(row!.content).not.toContain("boleto");
  });

  test("P2.1: contextFor(owner, bot, '') preserves overflow essentials like undefined", async () => {
    const store = createMemoryStore(db, { limit: 100, agentLimit: 100 });
    const plugins = {
      listForAgent: async () => ({ tools: [] }),
      listServers: async () => [],
      agentOwner: async () => OWNER,
      connectionsFor: async () => [],
      brokeredConnectionsFor: async () => [],
      deploymentConnectionFor: async () => null,
      callTool: async () => ({ isError: false, text: "" }),
    };
    const ingestion = createMemoryIngestion({
      store,
      plugins: plugins as never,
    });

    // Insert 20 essential memories of ~500 chars each; oldest contains marker.
    await store.formMemory(OWNER, {
      agentId: BOT1,
      content: `Regra crítica cofre 42: ${"a".repeat(460)}`,
      sourceApp: "Notes",
      essential: true,
    });
    for (let i = 0; i < 19; i += 1) {
      await store.formMemory(OWNER, {
        agentId: BOT1,
        content: `Essencial ${i}: ${"b".repeat(460)}`,
        sourceApp: "Notes",
        essential: true,
      });
    }

    const withEmpty = await ingestion.contextFor(OWNER, BOT1, "");
    const withSpaces = await ingestion.contextFor(OWNER, BOT1, "   ");
    expect(withEmpty).toContain("cofre 42");
    expect(withSpaces).toContain("cofre 42");
  });

  test("P2.2 & P2.3: undoMerge returns conflict (409) after manual edit or out-of-order undo", async () => {
    const store = createMemoryStore(db, { agentLimit: 2 });
    const app = new Hono<{ Variables: AppVariables }>();
    app.use("*", async (c, next) => {
      c.set("actor", {
        id: OWNER,
        email: `${OWNER}@example.test`,
        role: "admin",
      });
      await next();
    });
    app.route(
      "/api/memories",
      createMemoryRoutes(store, {} as never, async (_c, next) => {
        await next();
      }),
    );

    // Seed 2 memories, then trigger 2 chained merges A and B on target.
    await store.formMemory(OWNER, {
      agentId: BOT1,
      content: "Projeto Aurora usa banco Postgres versão 16 em produção.",
      sourceApp: "Docs",
    });
    await store.formMemory(OWNER, {
      agentId: BOT1,
      content: "Férias do time de vendas ficam em janeiro.",
      sourceApp: "HR",
    });
    const mergeA = await store.formMemory(OWNER, {
      agentId: BOT1,
      content:
        "Projeto Aurora usa banco Postgres com replicação síncrona em produção.",
      sourceApp: "Docs",
    });
    expect(mergeA.mergeId).toBeTruthy();

    // Small delay so merge B has a strictly newer timestamp.
    await new Promise((r) => setTimeout(r, 15));
    const mergeB = await store.formMemory(OWNER, {
      agentId: BOT1,
      content:
        "Projeto Aurora usa banco Postgres com backup diário em produção.",
      sourceApp: "Docs",
    });
    expect(mergeB.mergeId).toBeTruthy();

    // P2.3: Trying to undo A while newer merge B is still applied -> 409 conflict.
    const outOfOrder = await app.request(
      `/api/memories/merges/${mergeA.mergeId}/undo`,
      { method: "POST" },
    );
    expect(outOfOrder.status).toBe(409);

    // Undo B (latest) succeeds.
    const undoB = await app.request(
      `/api/memories/merges/${mergeB.mergeId}/undo`,
      { method: "POST" },
    );
    expect(undoB.status).toBe(200);

    // Now person manually edits the target memory -> P2.2: undoing A must return 409 and preserve edit.
    await new Promise((r) => setTimeout(r, 15));
    await store.update(OWNER, mergeA.id, {
      content: "Projeto Aurora foi editado manualmente pela pessoa.",
    });
    const undoAfterEdit = await app.request(
      `/api/memories/merges/${mergeA.mergeId}/undo`,
      { method: "POST" },
    );
    expect(undoAfterEdit.status).toBe(409);

    const [row] = await db
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.id, mergeA.id));
    expect(row!.content).toBe(
      "Projeto Aurora foi editado manualmente pela pessoa.",
    );
  });

  test("P3: retrieve with NUL-only query does not throw PostgresError", async () => {
    const store = createMemoryStore(db);
    const rows = await store.retrieve(OWNER, [], "\u0000 a de");
    expect(rows).toEqual([]);
  });

  test("P3 global cap: concurrent writes from two bots never exceed person limit", async () => {
    const store = createMemoryStore(db, { limit: 3, agentLimit: 10 });
    await store.create(OWNER, { content: "Base 1" });
    await store.create(OWNER, { content: "Base 2" });

    const results = await Promise.allSettled([
      store.formMemory(OWNER, {
        agentId: BOT1,
        content: "Fato concorrente do bot 1",
        sourceApp: "Slack",
      }),
      store.formMemory(OWNER, {
        agentId: BOT2,
        content: "Fato concorrente do bot 2",
        sourceApp: "Slack",
      }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });
});
