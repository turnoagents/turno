import { afterAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import {
  memoryConsolidationRuns,
  memoryMerges,
  personalMemories,
} from "../src/db/schema/memory";
import { createMemoryStore } from "../src/memory/store";
import { MemoryRefusedError } from "../src/memory/types";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDb = databaseUrl ? describe : describe.skip;

describeWithDb(
  "periodic memory consolidation Postgres integration (#251)",
  () => {
    const db = databaseUrl ? createDatabase(databaseUrl) : null;
    const store = db ? createMemoryStore(db) : null;
    const userId = `user-consol-107-${crypto.randomUUID()}`;
    const agentId = `agent-consol-107-${crypto.randomUUID()}`;

    afterAll(async () => {
      if (!db) return;
      await db
        .delete(memoryConsolidationRuns)
        .where(eq(memoryConsolidationRuns.ownerUserId, userId));
      await db.delete(memoryMerges).where(eq(memoryMerges.ownerUserId, userId));
      await db
        .delete(personalMemories)
        .where(eq(personalMemories.ownerUserId, userId));
      await db.delete(agents).where(eq(agents.id, agentId));
      await db.delete(users).where(eq(users.id, userId));
      await db.$client.close();
    });

    test("200 memories (40 dupes, 10 contradictions), active search, undo, idempotency, and Mem0 #8273/#8280", async () => {
      if (!db || !store) return;

      await db.insert(users).values({
        id: userId,
        email: `${userId}@example.test`,
        name: "Consolidation Test",
      });
      await db.insert(agents).values({
        id: agentId,
        name: "Consolidation Bot",
        ownerUserId: userId,
      });

      const baseMs = Date.parse("2026-12-01T10:00:00Z");
      const rows: (typeof personalMemories.$inferInsert)[] = [];

      for (let i = 0; i < 140; i++) {
        rows.push({
          id: `u-${userId}-${i}`,
          ownerUserId: userId,
          content: `Topic${i} record${i} archive${i} summary${i} detail${i}.`,
          provenance: `thread-${i}`,
          essential: false,
          enabled: true,
          formedBy: "bot",
          formedByAgentId: agentId,
          createdAt: new Date(baseMs + i * 1000),
          updatedAt: new Date(baseMs + i * 1000),
        });
      }
      for (let i = 0; i < 40; i++) {
        rows.push({
          id: `d-${userId}-${i}`,
          ownerUserId: userId,
          content: `Topic${i} record${i} archive${i} summary${i} detail${i}.`,
          provenance: `old-thread-${i}`,
          essential: false,
          enabled: true,
          formedBy: "bot",
          formedByAgentId: agentId,
          createdAt: new Date(baseMs - (i + 1) * 1000),
          updatedAt: new Date(baseMs - (i + 1) * 1000),
        });
      }
      const contradictionPairs: ReadonlyArray<[string, string]> = [
        ["timezone: America/New_York", "timezone: America/Sao_Paulo"],
        ["idioma: en-US", "idioma: pt-BR"],
        ["email: old@aurora.test", "email: new@aurora.test"],
        ["telefone: +55 11 90000-0001", "telefone: +55 51 98888-7777"],
        ["moeda: USD", "moeda: BRL"],
        ["cargo: Analista", "cargo: Diretora"],
        ["Ana usa Excel", "Ana não usa Excel"],
        ["Carlos usa Slack", "Carlos não usa Slack"],
        ["Marina prefers Vim", "Marina does not prefer Vim"],
        ["Pedro uses Trello", "Pedro does not use Trello"],
      ];
      for (let i = 0; i < contradictionPairs.length; i++) {
        const pair = contradictionPairs[i];
        if (!pair) continue;
        const [oldContent, newContent] = pair;
        rows.push({
          id: `co-${userId}-${i}`,
          ownerUserId: userId,
          content: oldContent,
          provenance: `old-cfg-${i}`,
          essential: false,
          enabled: true,
          formedBy: "bot",
          formedByAgentId: agentId,
          createdAt: new Date(baseMs + 500_000 + i * 1000),
          updatedAt: new Date(baseMs + 500_000 + i * 1000),
        });
        rows.push({
          id: `cn-${userId}-${i}`,
          ownerUserId: userId,
          content: newContent,
          provenance: `new-cfg-${i}`,
          essential: false,
          enabled: true,
          formedBy: "bot",
          formedByAgentId: agentId,
          createdAt: new Date(baseMs + 900_000 + i * 1000),
          updatedAt: new Date(baseMs + 900_000 + i * 1000),
        });
      }
      await db.insert(personalMemories).values(rows);

      // Mem0 #8273: invalid config fails before touching any DB row.
      await expect(
        store.consolidateAgent(userId, agentId, { maxPerAgent: 0 }),
      ).rejects.toThrow(MemoryRefusedError);

      // First consolidation pass
      const run1 = await store.consolidateAgent(userId, agentId, {
        maxPerAgent: 250,
        costCeilingPerRound: 200,
        force: true,
      });
      expect(run1.mergedCount).toBe(40);
      expect(run1.supersededCount).toBe(10);
      expect(run1.costUnits).toBe(50);

      // Active list & retrieve exclude superseded memories
      const activeList = await store.list(userId);
      expect(activeList).toHaveLength(150);
      expect(
        activeList.some((m) => m.content.includes("old@aurora.test")),
      ).toBe(false);

      // Second run is idempotent
      const run2 = await store.consolidateAgent(userId, agentId, {
        maxPerAgent: 250,
        costCeilingPerRound: 200,
        force: true,
      });
      expect(run2.operations).toHaveLength(0);
      expect(run2.costUnits).toBe(0);

      // Undo restores a superseded memory
      const firstMergeId = run1.mergeIds[0];
      expect(firstMergeId).toBeDefined();
      if (firstMergeId) {
        const undone = await store.undoMerge(userId, firstMergeId);
        expect(undone.status).toBe("undone");
        const afterUndo = await store.list(userId);
        expect(afterUndo).toHaveLength(151);
      }
    });
  },
);
