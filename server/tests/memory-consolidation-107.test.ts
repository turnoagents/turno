import { describe, expect, test } from "bun:test";
import {
  type ConsolidatableMemory,
  type ConsolidationOperation,
  isWithinQuietHours,
  planAgentConsolidation,
  validateConsolidationConfig,
} from "../src/memory/consolidation";
import { createMemoryRoutes } from "../src/memory/routes";
import { createMemoryStore } from "../src/memory/store";
import { MemoryRefusedError } from "../src/memory/types";

const applyPlan = (
  memories: ConsolidatableMemory[],
  operations: ConsolidationOperation[],
  at = new Date("2026-12-12T03:00:00Z"),
): ConsolidatableMemory[] => {
  const byId = new Map(memories.map((m) => [m.id, { ...m }]));
  for (const op of operations) {
    if (op.kind === "merge") {
      const target = byId.get(op.targetMemoryId);
      if (target) {
        target.content = op.mergedContent;
        target.provenance = op.mergedProvenance;
      }
    }
    const source = byId.get(op.sourceMemoryId);
    if (source) {
      source.supersededAt = at;
      source.supersededById = op.kind === "limit" ? null : op.targetMemoryId;
      source.supersededReason = op.reason;
    }
  }
  return [...byId.values()];
};

const undoOperation = (
  memories: ConsolidatableMemory[],
  op: ConsolidationOperation,
): ConsolidatableMemory[] => {
  const byId = new Map(memories.map((m) => [m.id, { ...m }]));
  const target = byId.get(op.targetMemoryId);
  if (target) {
    target.content = op.originalContent;
    target.provenance = op.originalProvenance;
    if (op.kind === "limit") {
      target.supersededAt = null;
      target.supersededById = null;
      target.supersededReason = null;
    }
  }
  if (op.sourceMemoryId !== op.targetMemoryId) {
    const source = byId.get(op.sourceMemoryId);
    if (source) {
      source.supersededAt = null;
      source.supersededById = null;
      source.supersededReason = null;
    }
  }
  return [...byId.values()];
};

const activeSearch = (memories: ConsolidatableMemory[], query: string) => {
  const q = query.toLowerCase();
  return memories.filter(
    (m) =>
      m.enabled !== false &&
      !m.deletedAt &&
      !m.supersededAt &&
      m.content.toLowerCase().includes(q),
  );
};

describe("periodic agent memory consolidation (#251)", () => {
  test("200 memories with 40 duplicates and 10 contradictions: expected counts, active search excludes superseded, undo restores state, idempotent on rerun", () => {
    const owner = "user-1";
    const agent = "agent-1";
    const baseMs = Date.parse("2026-12-01T10:00:00Z");
    const dataset: ConsolidatableMemory[] = [];

    // 140 unique standalone memories (distinct tokens so none are false duplicates)
    for (let i = 0; i < 140; i++) {
      dataset.push({
        id: `uniq-${i}`,
        ownerUserId: owner,
        agentId: agent,
        content: `Topic${i} record${i} archive${i} summary${i} detail${i}.`,
        provenance: `thread-${i}`,
        essential: false,
        updatedAt: new Date(baseMs + i * 1000),
      });
    }

    // 40 duplicates (paired with uniq-0..39, older timestamps)
    for (let i = 0; i < 40; i++) {
      dataset.push({
        id: `dup-${i}`,
        ownerUserId: owner,
        agentId: agent,
        content: `Topic${i} record${i} archive${i} summary${i} detail${i}.`,
        provenance: `old-thread-${i}`,
        essential: false,
        updatedAt: new Date(baseMs - (i + 1) * 1000),
      });
    }

    // 10 certain contradiction pairs = 20 memories (closed single-value KV keys + same-subject polarity)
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
      dataset.push({
        id: `contra-old-${i}`,
        ownerUserId: owner,
        agentId: agent,
        content: oldContent,
        provenance: `old-cfg-${i}`,
        essential: false,
        updatedAt: new Date(baseMs + 500_000 + i * 1000),
      });
      dataset.push({
        id: `contra-new-${i}`,
        ownerUserId: owner,
        agentId: agent,
        content: newContent,
        provenance: `new-cfg-${i}`,
        essential: false,
        updatedAt: new Date(baseMs + 900_000 + i * 1000),
      });
    }

    expect(dataset).toHaveLength(200);

    const plan1 = planAgentConsolidation(dataset, owner, agent, {
      maxPerAgent: 250,
      costCeilingPerRound: 200,
      force: true,
    });

    expect(plan1.scannedCount).toBe(200);
    expect(plan1.mergedCount).toBe(40);
    expect(plan1.supersededCount).toBe(10);
    expect(plan1.trimmedCount).toBe(0);
    expect(plan1.costUnits).toBe(50);

    const after1 = applyPlan(dataset, plan1.operations);
    // Nothing was hard-deleted: all 200 rows still exist.
    expect(after1).toHaveLength(200);
    // Active memories: 200 - 40 duplicates - 10 superseded contradictions = 150.
    const activeAfter1 = after1.filter((m) => !m.supersededAt);
    expect(activeAfter1).toHaveLength(150);

    // Active search excludes superseded old contradiction values and returns only newer values.
    expect(activeSearch(after1, "old@aurora.test")).toHaveLength(0);
    expect(activeSearch(after1, "new@aurora.test")).toHaveLength(1);

    // Idempotent: running consolidation a second time changes nothing.
    const plan2 = planAgentConsolidation(after1, owner, agent, {
      maxPerAgent: 250,
      costCeilingPerRound: 200,
      force: true,
    });
    expect(plan2.operations).toHaveLength(0);
    expect(plan2.costUnits).toBe(0);

    // Undo restores all operations cleanly back to 200 active memories.
    let restored = after1;
    for (const op of [...plan1.operations].reverse()) {
      restored = undoOperation(restored, op);
    }
    expect(restored.filter((m) => !m.supersededAt)).toHaveLength(200);
    expect(activeSearch(restored, "old@aurora.test")).toHaveLength(1);
  });

  test("no false contradictions for copula, location/org, open key:value, or different polarity subjects (pt-BR and en, both orders)", () => {
    const safePairs: ReadonlyArray<[string, string]> = [
      // pt-BR examples from review
      ["O cliente é exigente", "O cliente é a Clínica Aurora"],
      ["Preferência: respostas curtas", "Preferência: escrever em pt-BR"],
      ["Ana trabalha em casa às sextas", "Ana trabalha na Aurora"],
      ["Ana usa Excel", "O cliente não usa Excel"],
      // en equivalents
      ["The client is demanding", "The client is Aurora Clinic"],
      ["Preference: short answers", "Preference: write in English"],
      ["Ana works at home on Fridays", "Ana works at Aurora"],
      ["Ana uses Excel", "The client does not use Excel"],
      // a different act on the same target is not a clash (Atlas review)
      ["Ana gosta de Excel", "Ana não usa Excel"],
      ["Ana likes Excel", "Ana does not use Excel"],
    ];

    for (const [first, second] of safePairs) {
      for (const [a, b] of [
        [first, second],
        [second, first],
      ] as const) {
        const memories: ConsolidatableMemory[] = [
          {
            id: "m-1",
            ownerUserId: "u1",
            agentId: "a1",
            content: a,
            provenance: "chat-1",
            essential: false,
            updatedAt: new Date("2026-12-01T10:00:00Z"),
          },
          {
            id: "m-2",
            ownerUserId: "u1",
            agentId: "a1",
            content: b,
            provenance: "chat-2",
            essential: false,
            updatedAt: new Date("2026-12-02T10:00:00Z"),
          },
        ];
        const plan = planAgentConsolidation(memories, "u1", "a1", {
          force: true,
        });
        expect(plan.supersededCount).toBe(0);
        expect(plan.mergedCount).toBe(0);
        expect(plan.operations).toHaveLength(0);
      }
    }
  });

  test("certain contradictions: same-subject polarity and closed key:value list (pt-BR & en) always let newer win", () => {
    const certainPairs: ReadonlyArray<[string, string]> = [
      ["Ana usa Excel", "Ana não usa Excel"],
      ["Ana não usa Excel", "Ana usa Excel"],
      ["User uses dark mode", "User does not use dark mode"],
      ["fuso: America/New_York", "fuso: America/Sao_Paulo"],
      ["timezone: UTC", "fuso: America/Sao_Paulo"],
      ["idioma: en", "language: pt-BR"],
      ["e-mail: a@old.test", "email: b@new.test"],
      ["telefone: 1111-1111", "phone: 2222-2222"],
      ["moeda: USD", "currency: BRL"],
      ["cargo: Dev", "role: Tech Lead"],
    ];

    for (const [older, newer] of certainPairs) {
      const memories: ConsolidatableMemory[] = [
        {
          id: "old",
          ownerUserId: "u1",
          agentId: "a1",
          content: older,
          provenance: "chat-1",
          essential: false,
          updatedAt: new Date("2026-12-01T10:00:00Z"),
        },
        {
          id: "new",
          ownerUserId: "u1",
          agentId: "a1",
          content: newer,
          provenance: "chat-2",
          essential: false,
          updatedAt: new Date("2026-12-05T10:00:00Z"),
        },
      ];
      const plan = planAgentConsolidation(memories, "u1", "a1", {
        force: true,
      });
      expect(plan.supersededCount).toBe(1);
      expect(plan.operations[0]?.targetMemoryId).toBe("new");
      expect(plan.operations[0]?.sourceMemoryId).toBe("old");
    }
  });

  test("Mem0 #8280: superseding memory A and adding a corrected version never leaves old text alive in active search", () => {
    const owner = "user-1";
    const agent = "agent-1";
    const memories: ConsolidatableMemory[] = [
      {
        id: "mem-a-old",
        ownerUserId: owner,
        agentId: agent,
        content: "timezone: America/New_York",
        provenance: "chat-1",
        essential: false,
        updatedAt: new Date("2026-12-01T10:00:00Z"),
      },
      {
        id: "mem-b-new",
        ownerUserId: owner,
        agentId: agent,
        content: "timezone: America/Sao_Paulo",
        provenance: "chat-2",
        essential: false,
        updatedAt: new Date("2026-12-05T10:00:00Z"),
      },
    ];

    const plan = planAgentConsolidation(memories, owner, agent, {
      force: true,
    });
    expect(plan.supersededCount).toBe(1);
    const afterConsolidation = applyPlan(memories, plan.operations);

    // Now add a corrected version later (Mem0 #8280).
    const withCorrected: ConsolidatableMemory[] = [
      ...afterConsolidation,
      {
        id: "mem-c-corrected",
        ownerUserId: owner,
        agentId: agent,
        content: "timezone: Europe/Lisbon",
        provenance: "chat-3",
        essential: false,
        updatedAt: new Date("2026-12-10T10:00:00Z"),
      },
    ];
    const plan2 = planAgentConsolidation(withCorrected, owner, agent, {
      force: true,
    });
    const finalState = applyPlan(withCorrected, plan2.operations);

    expect(activeSearch(finalState, "America/New_York")).toHaveLength(0);
    expect(activeSearch(finalState, "America/Sao_Paulo")).toHaveLength(0);
    expect(activeSearch(finalState, "Europe/Lisbon")).toHaveLength(1);
  });

  test("undone pairs stay undone on subsequent consolidation rounds (in either direction)", () => {
    const memories: ConsolidatableMemory[] = [
      {
        id: "m-old",
        ownerUserId: "u1",
        agentId: "a1",
        content: "timezone: UTC",
        provenance: "chat-1",
        essential: false,
        updatedAt: new Date("2026-12-01T10:00:00Z"),
      },
      {
        id: "m-new",
        ownerUserId: "u1",
        agentId: "a1",
        content: "timezone: America/Sao_Paulo",
        provenance: "chat-2",
        essential: false,
        updatedAt: new Date("2026-12-05T10:00:00Z"),
      },
      {
        id: "dup-old",
        ownerUserId: "u1",
        agentId: "a1",
        content: "Weekly standup happens every Monday morning at nine.",
        provenance: "chat-3",
        essential: false,
        updatedAt: new Date("2026-12-01T10:00:00Z"),
      },
      {
        id: "dup-new",
        ownerUserId: "u1",
        agentId: "a1",
        content: "Weekly standup happens every Monday morning at nine.",
        provenance: "chat-4",
        essential: false,
        updatedAt: new Date("2026-12-06T10:00:00Z"),
      },
    ];

    const plan1 = planAgentConsolidation(memories, "u1", "a1", { force: true });
    expect(plan1.operations).toHaveLength(2);

    // Undo both operations and pass them as undone pairs (including reversed direction).
    const undonePairs = [
      { targetMemoryId: "m-old", sourceMemoryId: "m-new" },
      { targetMemoryId: "dup-new", sourceMemoryId: "dup-old" },
    ];
    const plan2 = planAgentConsolidation(
      memories,
      "u1",
      "a1",
      { force: true },
      undonePairs,
    );
    expect(plan2.operations).toHaveLength(0);
    expect(plan2.mergedCount).toBe(0);
    expect(plan2.supersededCount).toBe(0);
  });

  test("two owners sharing the same agentId never mix during consolidation", () => {
    const sharedAgent = "agent-shared";
    const memories: ConsolidatableMemory[] = [
      {
        id: "u1-m1",
        ownerUserId: "owner-1",
        agentId: sharedAgent,
        content: "timezone: America/Sao_Paulo",
        provenance: "chat-1",
        essential: false,
        updatedAt: new Date("2026-12-01T10:00:00Z"),
      },
      {
        id: "u2-m1",
        ownerUserId: "owner-2",
        agentId: sharedAgent,
        content: "timezone: Europe/London",
        provenance: "chat-2",
        essential: false,
        updatedAt: new Date("2026-12-05T10:00:00Z"),
      },
    ];

    const planOwner1 = planAgentConsolidation(
      memories,
      "owner-1",
      sharedAgent,
      { force: true },
    );
    const planOwner2 = planAgentConsolidation(
      memories,
      "owner-2",
      sharedAgent,
      { force: true },
    );

    expect(planOwner1.scannedCount).toBe(1);
    expect(planOwner1.operations).toHaveLength(0);
    expect(planOwner2.scannedCount).toBe(1);
    expect(planOwner2.operations).toHaveLength(0);
  });

  test("POST /consolidate/:agentId ignores malicious body config and enforces bot access", async () => {
    let receivedArgs:
      | { owner: string; agentId: string; config?: Record<string, unknown> }
      | undefined;

    const fakeStore = {
      consolidateAgent: async (
        owner: string,
        agentId: string,
        config?: Record<string, unknown>,
      ) => {
        receivedArgs = { owner, agentId, config };
        return {
          runId: "run-1",
          scannedCount: 0,
          mergedCount: 0,
          supersededCount: 0,
          trimmedCount: 0,
          costUnits: 0,
          costCeiling: 100,
          budgetExhausted: false,
          operations: [],
          mergeIds: [],
        };
      },
    } as never;

    const routes = createMemoryRoutes(
      fakeStore,
      {} as never,
      async (context, next) => {
        context.set("actor", {
          id: "user-1",
          email: "u1@example.test",
          name: "User 1",
          role: "user",
        });
        await next();
      },
      undefined,
      async (actor, botId) => actor.id === "user-1" && botId === "bot-owned",
    );

    // Malicious body attempting to override maxPerAgent=1 & costCeilingPerRound=1 is ignored.
    const okRes = await routes.request("/consolidate/bot-owned", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ maxPerAgent: 1, costCeilingPerRound: 1 }),
    });
    expect(okRes.status).toBe(200);
    expect(receivedArgs).toEqual({
      owner: "user-1",
      agentId: "bot-owned",
      config: { force: true },
    });

    // Unauthorized bot returns 404 and does not run consolidation.
    receivedArgs = undefined;
    const deniedRes = await routes.request("/consolidate/bot-other", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ maxPerAgent: 1 }),
    });
    expect(deniedRes.status).toBe(404);
    expect(receivedArgs).toBeUndefined();
  });

  test("undoing a merge chain (A absorbed B, then C absorbed A) returns conflict and never overwrites C", async () => {
    const mergeAB = {
      id: "merge-ab",
      ownerUserId: "u1",
      agentId: "a1",
      targetMemoryId: "mem-a",
      sourceMemoryId: "mem-b",
      kind: "merge" as const,
      originalContent: "Original A",
      originalProvenance: "p-a",
      originalEssential: false,
      incomingContent: "Original B",
      incomingProvenance: "p-b",
      mergedContent: "Merged AB",
      mergedProvenance: "p-ab",
      status: "applied" as const,
      createdAt: new Date("2026-12-01T10:00:00Z"),
      undoneAt: null,
    };
    const mergeCA = {
      id: "merge-ca",
      ownerUserId: "u1",
      agentId: "a1",
      targetMemoryId: "mem-c",
      sourceMemoryId: "mem-a",
      kind: "merge" as const,
      originalContent: "Original C",
      originalProvenance: "p-c",
      originalEssential: false,
      incomingContent: "Merged AB",
      incomingProvenance: "p-ab",
      mergedContent: "Merged CAB",
      mergedProvenance: "p-cab",
      status: "applied" as const,
      createdAt: new Date("2026-12-02T10:00:00Z"),
      undoneAt: null,
    };

    let updateCalled = false;
    let txSelectStep = 0;
    const makeSelectChain = (rows: unknown[]) => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    });

    const fakeDb = {
      select: () => makeSelectChain([mergeAB]),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        const tx = {
          execute: async () => [],
          select: () => {
            txSelectStep += 1;
            if (txSelectStep === 1) return makeSelectChain([mergeAB]);
            // Step 2: newerMerge query finds mergeCA (where sourceMemoryId === mem-a)
            if (txSelectStep === 2)
              return makeSelectChain([{ id: mergeCA.id }]);
            return makeSelectChain([]);
          },
          update: () => {
            updateCalled = true;
            return { set: () => ({ where: async () => [] }) };
          },
        };
        return fn(tx);
      },
    } as never;

    const store = createMemoryStore(fakeDb);
    const result = await store.undoMerge("u1", "merge-ab");

    expect("kind" in result && result.kind === "conflict").toBe(true);
    expect(updateCalled).toBe(false);
  });

  test("Mem0 #8273: invalid configuration fails BEFORE mutating any state", () => {
    const snapshot: ConsolidatableMemory[] = [
      {
        id: "m1",
        ownerUserId: "u1",
        agentId: "a1",
        content: "timezone: UTC",
        provenance: "chat",
        essential: false,
        updatedAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        id: "m2",
        ownerUserId: "u1",
        agentId: "a1",
        content: "timezone: BRT",
        provenance: "chat",
        essential: false,
        updatedAt: new Date("2026-12-02T00:00:00Z"),
      },
    ];
    const beforeJson = JSON.stringify(snapshot);

    expect(() =>
      planAgentConsolidation(snapshot, "u1", "a1", { maxPerAgent: 0 }),
    ).toThrow(MemoryRefusedError);
    expect(() =>
      planAgentConsolidation(snapshot, "u1", "a1", { costCeilingPerRound: -5 }),
    ).toThrow(MemoryRefusedError);
    expect(() =>
      validateConsolidationConfig({ quietHoursStart: 3, quietHoursEnd: 3 }),
    ).toThrow(MemoryRefusedError);
    expect(() => validateConsolidationConfig({ quietHoursStart: 25 })).toThrow(
      MemoryRefusedError,
    );

    expect(JSON.stringify(snapshot)).toBe(beforeJson);
  });

  test("essential ('guardar sempre') memories are never merged, superseded, or trimmed by per-agent limit", () => {
    const owner = "user-1";
    const agent = "agent-1";
    const memories: ConsolidatableMemory[] = [
      {
        id: "ess-1",
        ownerUserId: owner,
        agentId: agent,
        content: "timezone: America/Sao_Paulo",
        provenance: "person",
        essential: true,
        updatedAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        id: "ess-2",
        ownerUserId: owner,
        agentId: agent,
        content: "timezone: America/Sao_Paulo",
        provenance: "person",
        essential: true,
        updatedAt: new Date("2026-12-02T00:00:00Z"),
      },
      {
        id: "reg-1",
        ownerUserId: owner,
        agentId: agent,
        content: "timezone: Europe/London",
        provenance: "bot",
        essential: false,
        updatedAt: new Date("2026-12-03T00:00:00Z"),
      },
      {
        id: "reg-2",
        ownerUserId: owner,
        agentId: agent,
        content: "Quarterly report format uses tabular layout.",
        provenance: "bot",
        essential: false,
        updatedAt: new Date("2026-12-04T00:00:00Z"),
      },
    ];

    const plan = planAgentConsolidation(memories, owner, agent, {
      maxPerAgent: 1,
      costCeilingPerRound: 50,
      force: true,
    });
    const after = applyPlan(memories, plan.operations);

    // Both essential memories remain untouched & active despite identical content and maxPerAgent = 1.
    const ess1 = after.find((m) => m.id === "ess-1");
    expect(ess1).toBeDefined();
    expect(ess1!.supersededAt).toBeUndefined();
    const ess2 = after.find((m) => m.id === "ess-2");
    expect(ess2).toBeDefined();
    expect(ess2!.supersededAt).toBeUndefined();
    // Non-essential reg-1 was trimmed by maxPerAgent = 1, reg-2 survived.
    expect(plan.trimmedCount).toBe(1);
    const reg1 = after.find((m) => m.id === "reg-1");
    expect(reg1).toBeDefined();
    expect(reg1!.supersededReason).toBe("limit");
    const reg2 = after.find((m) => m.id === "reg-2");
    expect(reg2).toBeDefined();
    expect(reg2!.supersededAt).toBeUndefined();
  });

  test("cost ceiling caps operations, quiet hours respect owner timezone, and consolidateDueAgents isolates errors", async () => {
    // 06:30 UTC is 03:30 in America/Sao_Paulo (inside 02..05) and 15:30 in Asia/Tokyo (outside 02..05).
    const instant = new Date("2026-12-12T06:30:00Z");
    expect(
      isWithinQuietHours(
        instant,
        { quietHoursStart: 2, quietHoursEnd: 5 },
        "America/Sao_Paulo",
      ),
    ).toBe(true);
    expect(
      isWithinQuietHours(
        instant,
        { quietHoursStart: 2, quietHoursEnd: 5 },
        "Asia/Tokyo",
      ),
    ).toBe(false);
    // Fallback to server local time when timezone is absent or invalid.
    expect(
      isWithinQuietHours(
        new Date("2026-12-12T03:30:00"),
        { quietHoursStart: 2, quietHoursEnd: 5 },
        "Invalid/Timezone",
      ),
    ).toBe(true);

    const memories: ConsolidatableMemory[] = Array.from(
      { length: 6 },
      (_, i) => ({
        id: `m-${i}`,
        ownerUserId: "u1",
        agentId: "a1",
        content: `Repeated fact about quarterly roadmap delivery.`,
        provenance: `p-${i}`,
        essential: false,
        updatedAt: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 1000),
      }),
    );

    const capped = planAgentConsolidation(memories, "u1", "a1", {
      costCeilingPerRound: 2,
      force: true,
    });
    expect(capped.costUnits).toBe(2);
    expect(capped.budgetExhausted).toBe(true);
    expect(capped.operations).toHaveLength(2);

    // Error isolation in consolidateDueAgents: failing agent records status='error' and next agent succeeds.
    const recordedRuns: Record<string, unknown>[] = [];
    let callIdx = 0;
    const fakeDb = {
      execute: async () => [
        {
          owner_user_id: "u1",
          agent_id: "bot-fails",
          user_timezone: "America/Sao_Paulo",
        },
        {
          owner_user_id: "u2",
          agent_id: "bot-ok",
          user_timezone: "America/Sao_Paulo",
        },
      ],
      insert: () => ({
        values: async (val: Record<string, unknown>) => {
          recordedRuns.push(val);
        },
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        callIdx += 1;
        if (callIdx === 1) {
          throw new Error("simulated agent failure");
        }
        const tx = {
          execute: async () => [],
          select: () => ({
            from: () => ({
              where: async () => [],
            }),
          }),
          insert: () => ({
            values: async (val: Record<string, unknown>) => {
              recordedRuns.push(val);
            },
          }),
        };
        return fn(tx);
      },
    } as never;

    const store = createMemoryStore(fakeDb);
    const sweep = await store.consolidateDueAgents(
      { quietHoursStart: 2, quietHoursEnd: 5 },
      instant,
    );
    expect(sweep.skipped).toBe(false);
    expect(sweep.runs).toHaveLength(1);
    expect(
      recordedRuns.some(
        (r) => r.agentId === "bot-fails" && r.status === "error",
      ),
    ).toBe(true);
    expect(
      recordedRuns.some(
        (r) => r.agentId === "bot-ok" && r.status === "completed",
      ),
    ).toBe(true);
  });
});
