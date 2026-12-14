/**
 * Task 53 (#747 + #251) integration risks against a real PostgreSQL:
 * 1. listMerges/undoMerge isolation between people and repeat-undo safety
 * 2. concurrent formMemory at the per-agent ceiling
 * 3. substring fallback parameterisation (quotes, %, _, backslash)
 * 4. local-intelligence recallMemories on the Mac Turno database
 * 5. essential ~8 KB overflow still recalled by the turn message
 * 6. GET /api/memories compatibility fields
 * 7. search latency over 250 memories with the substring fallback
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { memoryMerges, personalMemories } from "../src/db/schema/memory";
import { createMemoryIngestion } from "../src/memory/ingestion";
import { createMemoryStore } from "../src/memory/store";
import { MemoryNotFoundError } from "../src/memory/types";
import { LocalIntelligence } from "../src/persistence/local-intelligence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `memory-747-${randomUUID()}`;
const owner = `${prefix}-owner`;
const otherOwner = `${prefix}-other-owner`;
const bot = `${prefix}-bot`;
const otherBot = `${prefix}-other-bot`;

const store = createMemoryStore(database, { limit: 10_000 });
const plugins = {
  listForAgent: async () => ({ tools: [] }),
  agentOwner: async () => owner,
} as never;
const ingestion = createMemoryIngestion({ store, plugins });

async function seedMemories(
  ownerUserId: string,
  agentId: string,
  contents: string[],
  options: { essential?: boolean; updatedAt?: Date } = {},
) {
  await database.insert(personalMemories).values(
    contents.map((content, index) => ({
      id: randomUUID(),
      ownerUserId,
      content,
      provenance: "Seed, observed 2026-06-01",
      reviewState: "confirmed" as const,
      formedBy: "bot" as const,
      formedByAgentId: agentId,
      essential: options.essential ?? false,
      updatedAt: options.updatedAt
        ? new Date(options.updatedAt.getTime() + index)
        : undefined,
    })),
  );
}

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: otherOwner, email: `${otherOwner}@example.test` },
  ]);
  await database.insert(agents).values([
    { id: bot, name: "Memory 747 Bot", type: "built_in", configuration: {} },
    {
      id: otherBot,
      name: "Other 747 Bot",
      type: "built_in",
      configuration: {},
    },
  ]);
});

afterAll(async () => {
  await database.delete(users).where(eq(users.id, owner));
  await database.delete(users).where(eq(users.id, otherOwner));
  await database.delete(agents).where(eq(agents.id, bot));
  await database.delete(agents).where(eq(agents.id, otherBot));
  await database.$client.close();
});

describe("risk 1: merge history and undo are per person", () => {
  test("B neither lists nor undoes A's merge; a second undo is a no-op", async () => {
    const limited = createMemoryStore(database, {
      limit: 10_000,
      agentLimit: 2,
    });
    await limited.formMemory(owner, {
      agentId: bot,
      content: "Cliente prefere relatório semanal enviado na sexta-feira.",
      sourceApp: "Docs",
    });
    await limited.formMemory(owner, {
      agentId: bot,
      content: "Cliente prefere relatório semanal em PDF na sexta-feira.",
      sourceApp: "Docs",
    });
    const merged = await limited.formMemory(owner, {
      agentId: bot,
      content: "Cliente prefere relatório semanal por e-mail na sexta-feira.",
      sourceApp: "Docs",
    });
    expect(merged.merged).toBe(true);
    expect(merged.canUndo).toBe(true);
    expect(merged.mergeId).toBeTruthy();

    const [aMerges, bMerges, otherBotMerges] = await Promise.all([
      limited.listMerges(owner),
      limited.listMerges(otherOwner),
      limited.listMerges(owner, otherBot),
    ]);
    expect(aMerges).toHaveLength(1);
    expect(aMerges[0]?.status).toBe("applied");
    expect(bMerges).toHaveLength(0);
    expect(otherBotMerges).toHaveLength(0);

    await expect(
      limited.undoMerge(otherOwner, merged.mergeId!),
    ).rejects.toBeInstanceOf(MemoryNotFoundError);

    const first = await limited.undoMerge(owner, merged.mergeId!);
    expect(first.status).toBe("undone");
    const [restored] = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.id, first.memoryId));
    expect(restored?.content).toBe(
      "Cliente prefere relatório semanal em PDF na sexta-feira.",
    );
    expect(await limited.agentUsage(owner, bot)).toMatchObject({ count: 2 });

    const second = await limited.undoMerge(owner, merged.mergeId!);
    expect(second).toEqual(first);
    const [afterSecond] = await database
      .select()
      .from(personalMemories)
      .where(eq(personalMemories.id, first.memoryId));
    expect(afterSecond?.content).toBe(restored?.content);
    const [mergeRow] = await database
      .select()
      .from(memoryMerges)
      .where(eq(memoryMerges.id, merged.mergeId!));
    expect(mergeRow?.status).toBe("undone");
  });
});

describe("risk 2: two concurrent formMemory calls at the ceiling", () => {
  test("two merges at the ceiling keep the count and both snapshots", async () => {
    const concurrentOwner = `${prefix}-concurrent-merge`;
    await database.insert(users).values({
      id: concurrentOwner,
      email: `${concurrentOwner}@example.test`,
    });
    await seedMemories(concurrentOwner, bot, [
      "Cliente prefere o relatório semanal enviado na sexta-feira.",
      "Cliente prefere o relatório semanal em PDF na sexta-feira.",
    ]);
    const limited = createMemoryStore(database, {
      limit: 10_000,
      agentLimit: 2,
    });

    const outcomes = await Promise.allSettled([
      limited.formMemory(concurrentOwner, {
        agentId: bot,
        content:
          "Cliente prefere o relatório semanal por e-mail na sexta-feira.",
        sourceApp: "Docs",
      }),
      limited.formMemory(concurrentOwner, {
        agentId: bot,
        content: "Cliente prefere o relatório semanal impresso na sexta-feira.",
        sourceApp: "Docs",
      }),
    ]);
    expect(outcomes.every((outcome) => outcome.status === "fulfilled")).toBe(
      true,
    );
    const merges = await limited.listMerges(concurrentOwner);
    expect(merges).toHaveLength(2);
    expect(await limited.agentUsage(concurrentOwner, bot)).toMatchObject({
      count: 2,
    });
    await database.delete(users).where(eq(users.id, concurrentOwner));
  });

  test("two inserts one below the ceiling never pass the ceiling", async () => {
    const nearOwner = `${prefix}-concurrent-near`;
    await database
      .insert(users)
      .values({ id: nearOwner, email: `${nearOwner}@example.test` });
    await seedMemories(nearOwner, bot, ["Memória semeada sobre o escritório."]);
    const limited = createMemoryStore(database, {
      limit: 10_000,
      agentLimit: 2,
    });

    const outcomes = await Promise.allSettled([
      limited.formMemory(nearOwner, {
        agentId: bot,
        content: "Fornecedor de café entrega às terças.",
        sourceApp: "Docs",
      }),
      limited.formMemory(nearOwner, {
        agentId: bot,
        content: "Sala de reuniões fica no segundo andar.",
        sourceApp: "Docs",
      }),
    ]);
    const count = (await limited.agentUsage(nearOwner, bot)).count;
    expect(count).toBeLessThanOrEqual(2);
    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    ).toBeGreaterThanOrEqual(1);
    await database.delete(users).where(eq(users.id, nearOwner));
  });
});

describe("risk 3: substring fallback as a bound parameter", () => {
  test("quotes, %, _ and backslash search without breaking the SQL", async () => {
    const specialOwner = `${prefix}-special`;
    await database
      .insert(users)
      .values({ id: specialOwner, email: `${specialOwner}@example.test` });
    const code = "Centro de custo CC-99482-BR para faturas de nuvem.";
    const literal = "Desconto de 100%_do_plano\\caminho no contrato.";
    await seedMemories(specialOwner, bot, [code, literal]);

    const formed = { botId: bot, heldServerIds: new Set<string>() };
    const byCode = await store.retrieve(specialOwner, [], "99482", formed, {
      limit: 10,
    });
    expect(byCode.map((memory) => memory.content)).toEqual([code]);

    const byLiteral = await store.retrieve(
      specialOwner,
      [],
      "100%_do_plano\\caminho",
      formed,
      { limit: 10 },
    );
    expect(byLiteral.map((memory) => memory.content)).toEqual([literal]);

    const injection = await store.retrieve(
      specialOwner,
      [],
      "'; drop table personal_memories; --",
      formed,
      { limit: 10 },
    );
    expect(injection).toHaveLength(0);
    expect(
      await database
        .select({ id: personalMemories.id })
        .from(personalMemories)
        .where(eq(personalMemories.ownerUserId, specialOwner)),
    ).toHaveLength(2);
    await database.delete(users).where(eq(users.id, specialOwner));
  });
});

describe("risk 4: local Turno recallMemories", () => {
  test("full-text pt/en and substring fallback work on the local database", async () => {
    const localOwner = `${prefix}-local`;
    await database
      .insert(users)
      .values({ id: localOwner, email: `${localOwner}@example.test` });
    await database.insert(personalMemories).values([
      {
        id: randomUUID(),
        ownerUserId: localOwner,
        content: "O relatório semanal de vendas sai toda sexta-feira às 17h.",
        provenance: "Seed",
        reviewState: "confirmed",
        formedBy: "person",
        essential: true,
        updatedAt: new Date("2025-01-01T10:00:00Z"),
      },
      {
        id: randomUUID(),
        ownerUserId: localOwner,
        content: "Send the weekly report to finance before Friday noon.",
        provenance: "Seed",
        reviewState: "confirmed",
        formedBy: "person",
        essential: true,
        updatedAt: new Date("2025-01-02T10:00:00Z"),
      },
      {
        id: randomUUID(),
        ownerUserId: localOwner,
        content: "Centro de custo interno: CC-99482-BR para faturas.",
        provenance: "Seed",
        reviewState: "confirmed",
        formedBy: "person",
        essential: true,
        updatedAt: new Date("2025-01-03T10:00:00Z"),
      },
    ]);

    const local = new LocalIntelligence(testDatabaseUrl());
    try {
      const pt = await local.recallMemories({
        userId: localOwner,
        query: "relatórios da semana",
        limit: 5,
      });
      expect(pt.memories[0]?.content).toContain("relatório semanal");
      const en = await local.recallMemories({
        userId: localOwner,
        query: "weekly reports",
        limit: 5,
      });
      expect(en.memories[0]?.content).toContain("weekly report");
      const fallback = await local.recallMemories({
        userId: localOwner,
        query: "99482",
        limit: 5,
      });
      expect(fallback.memories[0]?.content).toContain("CC-99482-BR");
    } finally {
      await local.close();
      await database.delete(users).where(eq(users.id, localOwner));
    }
  });
});

describe("risk 5: essential overflow still reaches the turn", () => {
  test("the oldest essential pushed out by the 8 KB cap is quoted when the message names it", async () => {
    const capOwner = `${prefix}-cap`;
    await database
      .insert(users)
      .values({ id: capOwner, email: `${capOwner}@example.test` });
    const essentialContents = Array.from({ length: 24 }, (_, index) => {
      return index === 23
        ? `Regra antiga essencial sobre contratos de locação comercial. ${"locação ".repeat(55)}`
        : `Preferência essencial recente ${index}. ${"detalhe ".repeat(62)}`;
    });
    await database.insert(personalMemories).values(
      essentialContents.map((content, index) => ({
        id: randomUUID(),
        ownerUserId: capOwner,
        content,
        provenance: "Seed",
        reviewState: "confirmed" as const,
        formedBy: "person" as const,
        essential: true,
        updatedAt: new Date(2026, 0, 1, 0, index),
      })),
    );

    const context = await ingestion.contextFor(
      capOwner,
      bot,
      "contrato de locação comercial",
    );
    expect(context).toContain("contratos de locação comercial");
    expect(Buffer.byteLength(context, "utf8")).toBeLessThan(16_500);
    await database.delete(users).where(eq(users.id, capOwner));
  });
});

describe("acceptance: the oldest relevant memory among 250 reaches the turn", () => {
  test("the full-text search finds the old relevant fact when the message names it", async () => {
    const fullOwner = `${prefix}-full`;
    await database
      .insert(users)
      .values({ id: fullOwner, email: `${fullOwner}@example.test` });
    await database.insert(personalMemories).values(
      Array.from({ length: 250 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: fullOwner,
        content:
          index === 0
            ? "Política de reembolso de viagens corporativas exige nota fiscal em até 5 dias."
            : `Registro rotineiro número ${index} sobre estoque de papelaria.`,
        provenance: "Seed",
        reviewState: "confirmed" as const,
        formedBy: "person" as const,
        updatedAt: new Date(2026, 0, 1, 0, index),
      })),
    );

    const context = await ingestion.contextFor(
      fullOwner,
      bot,
      "reembolso de viagens",
    );
    expect(context).toContain("reembolso de viagens corporativas");
    await database.delete(users).where(eq(users.id, fullOwner));
  });
});

describe("risk 6: GET /api/memories keeps the old fields", () => {
  test("usage still carries count, limit and nearLimit and adds the per-agent counter", async () => {
    const usage = await store.usage(owner);
    expect(usage).toMatchObject({
      count: expect.any(Number),
      limit: 10_000,
      nearLimit: false,
      agentLimit: 250,
    });
    expect(Array.isArray(usage.byAgent)).toBe(true);
    for (const row of usage.byAgent) {
      expect(row).toMatchObject({
        agentId: expect.any(String),
        count: expect.any(Number),
        limit: 250,
        nearLimit: expect.any(Boolean),
        label: `${row.count} de 250`,
      });
    }
  });
});

describe("risk 7: search latency over 250 memories", () => {
  test("fallback search over a full agent stays interactive", async () => {
    const perfOwner = `${prefix}-perf`;
    await database
      .insert(users)
      .values({ id: perfOwner, email: `${perfOwner}@example.test` });
    await database.insert(personalMemories).values(
      Array.from({ length: 250 }, (_, index) => ({
        id: randomUUID(),
        ownerUserId: perfOwner,
        content:
          index === 0
            ? "Centro de custo interno CC-99482-BR para faturas de nuvem."
            : `Registro rotineiro ${index} sobre estoque de papelaria.`,
        provenance: "Seed",
        reviewState: "confirmed" as const,
        formedBy: "person" as const,
        updatedAt: new Date(2026, 0, 1, 0, index),
      })),
    );

    const samples: number[] = [];
    for (let run = 0; run < 10; run += 1) {
      const started = performance.now();
      const rows = await store.retrieve(perfOwner, [], "99482", undefined, {
        limit: 40,
      });
      samples.push(performance.now() - started);
      expect(rows[0]?.content).toContain("CC-99482-BR");
    }
    const average =
      samples.reduce((sum, value) => sum + value, 0) / samples.length;
    console.info(
      JSON.stringify({
        type: "memory-747-search-latency",
        rows: 250,
        samplesMs: samples.map((value) => Number(value.toFixed(1))),
        averageMs: Number(average.toFixed(1)),
      }),
    );
    expect(average).toBeLessThan(1_000);
    await database.delete(users).where(eq(users.id, perfOwner));
  });
});
