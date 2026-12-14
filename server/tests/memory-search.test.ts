import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ESSENTIAL_MEMORY_CHAR_CEILING,
  findSimilarMemoryToMerge,
  QUERYABLE_MEMORY_CHAR_CEILING,
  quoteMemoryContext,
  rankQueryableMemories,
  scoreMemoryMatch,
} from "../src/memory/search";

describe("bilingual search and ranking (pt and en)", () => {
  test("matches 'relatórios da semana' to 'relatório semanal' and 'weekly reports' to 'weekly report'", () => {
    const records = [
      {
        id: "mem-other",
        content: "Prefere reuniões curtas no período da tarde",
        updatedAt: new Date("2026-11-10T10:00:00Z"),
      },
      {
        id: "mem-pt",
        content: "Enviar o relatório semanal consolidado na sexta-feira",
        updatedAt: new Date("2026-01-05T10:00:00Z"),
      },
      {
        id: "mem-en",
        content: "Publish the weekly report for the operations team",
        updatedAt: new Date("2026-02-01T10:00:00Z"),
      },
    ];

    expect(
      rankQueryableMemories(records, "relatórios da semana").map((r) => r.id),
    ).toEqual(["mem-pt"]);
    expect(
      rankQueryableMemories(records, "weekly reports").map((r) => r.id),
    ).toEqual(["mem-en"]);
    expect(
      scoreMemoryMatch("relatório semanal", "relatórios da semana"),
    ).toBeGreaterThan(1);
    expect(scoreMemoryMatch("weekly report", "weekly reports")).toBeGreaterThan(
      1,
    );
  });

  test("ranks by relevance first and uses updatedAt DESC as tie-breaker", () => {
    const records = [
      {
        id: "partial-newer",
        content: "O relatório de custos foi arquivado ontem",
        updatedAt: new Date("2026-11-20T10:00:00Z"),
      },
      {
        id: "full-older",
        content: "Envio do relatório semanal para a diretoria",
        updatedAt: new Date("2026-03-01T10:00:00Z"),
      },
      {
        id: "full-newer",
        content: "Resumo do relatório semanal da operação",
        updatedAt: new Date("2026-09-01T10:00:00Z"),
      },
    ];

    expect(
      rankQueryableMemories(records, "relatórios da semana").map((r) => r.id),
    ).toEqual(["full-newer", "full-older", "partial-newer"]);
  });
});

describe("250 memories where the relevant one is the oldest", () => {
  test("recalls and quotes the oldest memory when its subject appears in the turn message", () => {
    const baseTime = new Date("2026-01-01T00:00:00Z").getTime();
    const all250 = Array.from({ length: 250 }, (_, index) => ({
      id: `mem-${index}`,
      content:
        index === 0
          ? "O ambiente do projeto Atlas utiliza a porta 8443 para conexões internas"
          : `Registro rotineiro número ${index} sobre estoque de papelaria`,
      provenance: "Docs",
      sourceId: null,
      essential: false,
      updatedAt: new Date(baseTime + index * 3_600_000),
    }));

    const relevant = rankQueryableMemories(
      all250,
      "Qual é a porta utilizada pelo ambiente do projeto Atlas?",
    );
    expect(relevant.length).toBeGreaterThan(0);
    expect(relevant[0]?.id).toBe("mem-0");

    const context = quoteMemoryContext(relevant);
    expect(context).toContain("mem-0");
    expect(context).toContain("porta 8443");
  });
});

describe("essential vs. queryable memory ceilings", () => {
  test("essential memories never exceed the ~8 KB ceiling", () => {
    const manyEssential = Array.from({ length: 40 }, (_, index) => ({
      id: `essential-${index}`,
      content: `Preferência fixa ${index}: ${"manter formato objetivo nas respostas diárias ".repeat(12)}`,
      provenance: "person",
      sourceId: null,
      essential: true,
    }));

    const context = quoteMemoryContext(manyEssential);
    expect(context.length).toBeGreaterThan(0);
    expect(context.length).toBeLessThanOrEqual(ESSENTIAL_MEMORY_CHAR_CEILING);
    expect(Buffer.byteLength(context, "utf8")).toBeLessThanOrEqual(
      ESSENTIAL_MEMORY_CHAR_CEILING,
    );
    expect(context).toContain("essential-0");
  });

  test("essential and queryable memories each respect their independent ~8 KB ceilings", () => {
    const essential = Array.from({ length: 25 }, (_, index) => ({
      id: `essential-${index}`,
      content: `Regra fixa ${index}: ${"contexto permanente da pessoa ".repeat(15)}`,
      provenance: "person",
      sourceId: null,
      essential: true,
    }));
    const queryable = Array.from({ length: 25 }, (_, index) => ({
      id: `queryable-${index}`,
      content: `Relatório semanal ${index}: ${"dados do fechamento semanal ".repeat(15)}`,
      provenance: "Sheets",
      sourceId: null,
      essential: false,
    }));

    const context = quoteMemoryContext([...essential, ...queryable]);
    expect(context).toContain("essential-0");
    expect(context).toContain("queryable-0");
    expect(Buffer.byteLength(context, "utf8")).toBeLessThanOrEqual(
      ESSENTIAL_MEMORY_CHAR_CEILING + QUERYABLE_MEMORY_CHAR_CEILING,
    );
  });
});

describe("near the 250 per-agent limit: merge or refuse with warning", () => {
  test("merges the 251st memory into a similar existing memory of the same agent and stays idempotent", () => {
    const baseTime = new Date("2026-01-01T00:00:00Z").getTime();
    const existing250 = Array.from({ length: 250 }, (_, index) => ({
      id: `bot-mem-${index}`,
      content:
        index === 42
          ? "Relatório semanal de vendas da Acme é enviado toda sexta-feira às 16h"
          : `Fato distinto número ${index} sobre infraestrutura de rede`,
      provenance:
        index === 42
          ? "Slack, observed 2026-03-01T10:00:00.000Z"
          : "Docs, observed 2026-01-01T00:00:00.000Z",
      reviewState: "confirmed" as const,
      updatedAt: new Date(baseTime + index * 60_000),
    }));

    const incomingContent =
      "Relatório semanal de vendas da Acme deve incluir margem líquida por região";
    const incomingProvenance = "Linear, observed 2026-04-02T14:00:00.000Z";

    const resolution = findSimilarMemoryToMerge(
      existing250,
      incomingContent,
      incomingProvenance,
    );
    expect(resolution).not.toBeNull();
    expect(resolution?.target.id).toBe("bot-mem-42");
    expect(resolution?.alreadyContained).toBe(false);
    expect(resolution?.mergedContent).toContain(
      "Relatório semanal de vendas da Acme é enviado toda sexta-feira às 16h",
    );
    expect(resolution?.mergedContent).toContain(incomingContent);
    expect(resolution?.mergedProvenance).toContain("Slack");
    expect(resolution?.mergedProvenance).toContain("Linear");

    const afterMerge = existing250.map((entry) =>
      entry.id === "bot-mem-42"
        ? {
            ...entry,
            content: resolution!.mergedContent,
            provenance: resolution!.mergedProvenance,
          }
        : entry,
    );
    const secondRun = findSimilarMemoryToMerge(
      afterMerge,
      incomingContent,
      incomingProvenance,
    );
    expect(secondRun?.target.id).toBe("bot-mem-42");
    expect(secondRun?.alreadyContained).toBe(true);
    expect(secondRun?.mergedContent).toBe(resolution?.mergedContent);
  });

  test("returns null when the 251st memory has no similar memory in the agent's 250 records", () => {
    const baseTime = new Date("2026-01-01T00:00:00Z").getTime();
    const existing250 = Array.from({ length: 250 }, (_, index) => ({
      id: `bot-mem-${index}`,
      content: `Seeded Bot fact ${index}`,
      provenance: "Seed",
      reviewState: "confirmed" as const,
      updatedAt: new Date(baseTime + index * 60_000),
    }));

    const resolution = findSimilarMemoryToMerge(
      existing250,
      "The 251st fact",
      "Docs, observed 2026-04-02T14:00:00.000Z",
    );
    expect(resolution).toBeNull();
  });
});

describe("single prompt injection and idempotent migration SQL", () => {
  test("PersonalMemoryMiddleware injects memory into messages only", () => {
    const toolsSource = readFileSync(
      new URL("../src/memory/tools.ts", import.meta.url),
      "utf8",
    );
    expect(toolsSource).toContain(
      'const PERSONAL_MEMORY_MESSAGE_ID = "openbot:personal-memory"',
    );
    expect(toolsSource).toContain("id: PERSONAL_MEMORY_MESSAGE_ID");
    expect(toolsSource).toContain(
      'entry.description !== "OpenBot personal memory"',
    );
    expect(toolsSource).not.toContain(
      '{ description: "OpenBot personal memory", value: content }',
    );
  });

  test("migration 0157_memory_tiers_and_search.sql uses IF NOT EXISTS on every DDL statement", () => {
    const migrationSql = readFileSync(
      new URL("../drizzle/0157_memory_tiers_and_search.sql", import.meta.url),
      "utf8",
    );
    const statements = migrationSql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);

    expect(statements).toHaveLength(3);
    expect(statements[0]).toBe(
      'ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "essential" boolean DEFAULT false NOT NULL;',
    );
    expect(statements[1]).toContain(
      'ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "tsv" tsvector GENERATED ALWAYS AS',
    );
    expect(statements[1]).toContain("to_tsvector('portuguese'::regconfig");
    expect(statements[1]).toContain("to_tsvector('english'::regconfig");
    expect(statements[2]).toBe(
      'CREATE INDEX IF NOT EXISTS "personal_memories_tsv_idx" ON "personal_memories" USING gin ("tsv");',
    );
  });

  test("the same sentence with or without its full stop is one memory, not two joined", () => {
    const resolution = findSimilarMemoryToMerge(
      [
        {
          id: "kept",
          content: "Prefere reuniões curtas pela manhã",
          provenance: "Slack",
          reviewState: "unreviewed" as const,
          updatedAt: new Date("2026-12-01T00:00:00Z"),
        },
      ],
      "Prefere reuniões curtas pela manhã.",
      "Linear",
    );
    expect(resolution?.alreadyContained).toBe(true);
    expect(resolution?.mergedContent).toBe(
      "Prefere reuniões curtas pela manhã",
    );
  });
});
