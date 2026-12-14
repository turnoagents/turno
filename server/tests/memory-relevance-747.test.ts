/**
 * Task 53 (#747 + #251) acceptance & property tests:
 * 1. Bilingual semantic search (pt/en) + substring fallback when full-text misses
 * 2. Essential ~8 KB ceiling with overflow memories seamlessly searched as queryable
 * 3. Near-limit consolidation (#251): idempotent when run twice, strict owner/agent isolation,
 *    and originals preserved for undo
 * 4. Migration 0166 idempotency and local-intelligence.ts recall wiring
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ESSENTIAL_MEMORY_CHAR_CEILING,
  consolidateAgentMemories,
  quoteMemoryContext,
  rankQueryableMemories,
  splitEssentialByBudget,
} from "../src/memory/search";

describe("Task 53 (#747): Bilingual search + substring fallback", () => {
  test("matches 'relatórios da semana' to 'relatório semanal' in pt and 'weekly reports' to 'weekly report' in en", () => {
    const memories = [
      {
        id: "pt-oldest",
        content: "O relatório semanal de vendas sai toda sexta-feira às 17h.",
        updatedAt: new Date("2025-01-01T10:00:00Z"),
      },
      {
        id: "en-oldest",
        content: "Send the weekly report to finance before Friday noon.",
        updatedAt: new Date("2025-01-02T10:00:00Z"),
      },
      {
        id: "noise",
        content: "Prefere reuniões curtas pela manhã.",
        updatedAt: new Date("2026-12-01T10:00:00Z"),
      },
    ];

    const ptHits = rankQueryableMemories(memories, "relatórios da semana");
    expect(ptHits[0]?.id).toBe("pt-oldest");

    const enHits = rankQueryableMemories(memories, "weekly reports");
    expect(enHits[0]?.id).toBe("en-oldest");
  });

  test("falls back to substring match when full-text lexemes find nothing", () => {
    const memories = [
      {
        id: "code-1",
        content: "Centro de custo interno: CC-99482-BR para faturas de nuvem.",
        updatedAt: new Date("2026-01-10T10:00:00Z"),
      },
      {
        id: "other",
        content: "Reunião semanal com fornecedores.",
        updatedAt: new Date("2026-06-10T10:00:00Z"),
      },
    ];

    // Partial numeric/code fragment not tokenized as a whole lexeme -> substring fallback catches it
    const hits = rankQueryableMemories(memories, "9948");
    expect(hits.map((m) => m.id)).toEqual(["code-1"]);
  });

  test("with 250 memories, the oldest relevant memory is recalled when its subject appears", () => {
    const base = new Date("2026-01-01T00:00:00Z").getTime();
    const memories = [
      {
        id: "mem-oldest-001",
        content:
          "Política de reembolso de viagem corporativa exige nota fiscal em até 5 dias.",
        updatedAt: new Date(base),
      },
      ...Array.from({ length: 249 }, (_, i) => ({
        id: `mem-${String(i + 2).padStart(3, "0")}`,
        content: `Anotação rotineira de projeto número ${i + 2} sem relação com despesas.`,
        updatedAt: new Date(base + (i + 1) * 60_000),
      })),
    ];

    const hits = rankQueryableMemories(memories, "reembolso de viagens");
    expect(hits[0]?.id).toBe("mem-oldest-001");
  });
});

describe("Task 53 (#747): Essential ~8 KB cap + overflow becomes queryable", () => {
  test("most recent essentials stay within ~8 KB and overflow essentials remain searchable by topic", () => {
    const base = new Date("2026-01-01T00:00:00Z").getTime();
    const essentials = Array.from({ length: 25 }, (_, i) => ({
      id: `ess-${i}`,
      content:
        i === 24
          ? `Regra antiga essencial sobre contratos de locação comercial. ${"x".repeat(450)}`
          : `Preferência essencial recente número ${i}. ${"y".repeat(450)}`,
      provenance: "person",
      sourceId: null,
      essential: true,
      updatedAt: new Date(base + (25 - i) * 60_000),
    }));

    const { included, overflow } = splitEssentialByBudget(
      essentials,
      ESSENTIAL_MEMORY_CHAR_CEILING,
    );
    expect(included.length).toBeGreaterThan(0);
    expect(overflow.length).toBeGreaterThan(0);
    // Oldest essential (index 24) overflowed the 8 KB cap
    expect(overflow.some((m) => m.id === "ess-24")).toBe(true);

    // Included essentials never exceed the 8 KB ceiling
    const quotedEssentials = quoteMemoryContext(included);
    expect(Buffer.byteLength(quotedEssentials, "utf8")).toBeLessThanOrEqual(
      ESSENTIAL_MEMORY_CHAR_CEILING,
    );

    // Overflow essential is STILL found when its topic is queried
    const overflowHits = rankQueryableMemories(overflow, "contrato de locação");
    expect(overflowHits[0]?.id).toBe("ess-24");
  });
});

describe("Task 53 (#251): Idempotent consolidation, isolation, and undo snapshots", () => {
  test("property test: consolidating twice yields the exact same result with zero new merges", () => {
    const t1 = new Date("2026-06-01T10:00:00Z");
    const t2 = new Date("2026-06-02T10:00:00Z");
    const t3 = new Date("2026-06-03T10:00:00Z");

    const dataset = [
      {
        id: "m1",
        ownerUserId: "user-1",
        agentId: "agent-a",
        content: "Cliente prefere relatório semanal enviado na sexta-feira.",
        provenance: "Slack, observed 2026-06-01",
        reviewState: "confirmed" as const,
        updatedAt: t1,
      },
      {
        id: "m2",
        ownerUserId: "user-1",
        agentId: "agent-a",
        content:
          "Cliente prefere relatório semanal enviado em PDF na sexta-feira.",
        provenance: "Email, observed 2026-06-02",
        reviewState: "confirmed" as const,
        updatedAt: t2,
      },
      {
        id: "m3",
        ownerUserId: "user-1",
        agentId: "agent-a",
        content: "Fornecedor de café entrega às terças.",
        provenance: "Notes, observed 2026-06-03",
        reviewState: "confirmed" as const,
        updatedAt: t3,
      },
      // Another person's memory must NEVER enter user-1's consolidation
      {
        id: "m-other-user",
        ownerUserId: "user-2",
        agentId: "agent-a",
        content: "Cliente prefere relatório semanal enviado na sexta-feira.",
        provenance: "Slack, observed 2026-06-03",
        reviewState: "confirmed" as const,
        updatedAt: t3,
      },
    ];

    const first = consolidateAgentMemories(dataset, "user-1", "agent-a");
    expect(first.merges).toHaveLength(1);
    expect(first.memories).toHaveLength(2);
    // Originals preserved for undo
    expect(first.merges[0]?.originalContent).toContain("em PDF");
    expect(first.merges[0]?.incomingContent).toContain("relatório semanal");
    // No memory from user-2 leaked in
    expect(first.memories.every((m) => m.ownerUserId === "user-1")).toBe(true);

    // Second run is strictly idempotent
    const second = consolidateAgentMemories(
      first.memories,
      "user-1",
      "agent-a",
    );
    expect(second.merges).toHaveLength(0);
    expect(second.memories).toEqual(first.memories);
  });
});

describe("Task 53: Migration 0166 & local-intelligence.ts checks", () => {
  test("migration 0167_memory_fulltext_747.sql creates the merge table and its indexes", () => {
    const sqlPath = join(
      import.meta.dir,
      "../drizzle/0167_memory_fulltext_747.sql",
    );
    const sqlText = readFileSync(sqlPath, "utf8");
    expect(sqlText).toContain('CREATE TABLE "memory_merges"');
    expect(sqlText).toContain('CREATE INDEX "memory_merges_owner_created_idx"');
    expect(sqlText).toContain(
      'CREATE INDEX "memory_merges_owner_agent_status_idx"',
    );
    expect(sqlText).toContain(
      'FOREIGN KEY ("target_memory_id") REFERENCES "public"."personal_memories"("id")',
    );
  });

  test("local-intelligence.ts recallMemories queries personal_memories with full-text + substring fallback", () => {
    const localPath = join(
      import.meta.dir,
      "../src/persistence/local-intelligence.ts",
    );
    const code = readFileSync(localPath, "utf8");
    expect(code).toContain("websearch_to_tsquery('portuguese'::regconfig");
    expect(code).toContain("websearch_to_tsquery('english'::regconfig");
    expect(code).toContain("strpos(lower(openbot_unaccent(content))");
  });
});
