/**
 * Sentinel attack suite for the integrated Vértice delivery 53+59 (memory) on top of 778ff2d27.
 *
 * The earlier 53 suite is reused as a regression. This file aims at what changed after it:
 * chain undo now compares content + provenance instead of updated_at, so the question is whether
 * a person's edit still blocks the undo, and whether undoing two merges in the right order restores
 * the base without losing anything.
 *
 * A failing "safe expectation" is a finding: the observed behaviour is printed and goes to
 * RELATORIO.md with a severity.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { AuthenticatedActor } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { memoryMerges, personalMemories } from "../src/db/schema/memory";
import type { MemoryIngestion } from "../src/memory/ingestion";
import { createMemoryRoutes } from "../src/memory/routes";
import { createMemoryStore } from "../src/memory/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `ataque-vn-mem-${randomUUID()}`;
const owners: string[] = [];
const bots: string[] = [];

const BASE = "Frota norte usa caminhao diesel na manutencao trimestral";
const MONTHLY = "Frota norte usa caminhao diesel na manutencao mensal";
const WEEKLY = "Frota norte usa caminhao diesel na manutencao semanal";
const OTHER = "O escritorio fica em Varsovia e abre as nove da manha";

async function makeOwner(label: string) {
  const id = `${prefix}-${label}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test` })
    .onConflictDoNothing();
  owners.push(id);
  return id;
}

async function makeBot(label: string) {
  const id = `${prefix}-${label}`;
  await database
    .insert(agents)
    .values({ id, name: id, type: "built_in", configuration: {} })
    .onConflictDoNothing();
  bots.push(id);
  return id;
}

const store = () =>
  createMemoryStore(database, { limit: 10_000, agentLimit: 2 });

/** Two merges on the same memory: base -> base+monthly -> base+monthly+weekly. */
async function makeChain(owner: string, bot: string) {
  const memoryStore = store();
  const first = await memoryStore.formMemory(owner, {
    agentId: bot,
    content: BASE,
    sourceApp: "Docs",
  });
  await memoryStore.formMemory(owner, {
    agentId: bot,
    content: OTHER,
    sourceApp: "Docs",
  });
  const mergedOnce = await memoryStore.formMemory(owner, {
    agentId: bot,
    content: MONTHLY,
    sourceApp: "Docs",
  });
  const mergedTwice = await memoryStore.formMemory(owner, {
    agentId: bot,
    content: WEEKLY,
    sourceApp: "Docs",
  });
  if (!mergedOnce.mergeId || !mergedTwice.mergeId)
    throw new Error("setup did not create both merges");
  const [row] = await database
    .select()
    .from(personalMemories)
    .where(eq(personalMemories.id, first.id));
  return {
    memoryId: first.id,
    firstMergeId: mergedOnce.mergeId,
    secondMergeId: mergedTwice.mergeId,
    mergedOnceContent: row ? `${BASE}\n§ ${MONTHLY}` : null,
    mergedTwiceContent: row?.content ?? null,
  };
}

async function readMemory(id: string) {
  const [row] = await database
    .select()
    .from(personalMemories)
    .where(eq(personalMemories.id, id));
  return row;
}

function memoryRoutes(actorId: string) {
  return createMemoryRoutes(
    store(),
    {} as MemoryIngestion,
    async (context, next) => {
      context.set("actor", { id: actorId } as AuthenticatedActor);
      await next();
    },
  );
}

afterAll(async () => {
  for (const id of owners)
    await database
      .delete(users)
      .where(eq(users.id, id))
      .catch(() => {});
  for (const id of bots)
    await database
      .delete(agents)
      .where(eq(agents.id, id))
      .catch(() => {});
  await database.$client.close();
});

describe("chain undo (#251/#747): content + provenance, not updated_at", () => {
  test("out-of-order undo is refused; the right order restores the base with both merges audited", async () => {
    const owner = await makeOwner("chain-order");
    const bot = await makeBot("chain-order-bot");
    const chain = await makeChain(owner, bot);

    const firstAttempt = await store().undoMerge(owner, chain.firstMergeId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-order-first",
        result: firstAttempt,
        content: (await readMemory(chain.memoryId))?.content,
      }),
    );
    expect(firstAttempt).toMatchObject({
      kind: "conflict",
      reason: "newer_merge_exists",
    });

    const second = await store().undoMerge(owner, chain.secondMergeId);
    expect(second).toMatchObject({ status: "undone" });
    const afterSecond = await readMemory(chain.memoryId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-order-after-second",
        content: afterSecond?.content,
        provenance: afterSecond?.provenance,
      }),
    );
    expect(afterSecond?.content).toBe(chain.mergedOnceContent);
    expect(afterSecond?.content).not.toContain("semanal");

    const first = await store().undoMerge(owner, chain.firstMergeId);
    expect(first).toMatchObject({ status: "undone" });
    const afterFirst = await readMemory(chain.memoryId);
    expect(afterFirst?.content).toBe(BASE);
    expect(afterFirst?.content).not.toContain("mensal");

    const merges = await database
      .select()
      .from(memoryMerges)
      .where(
        and(
          eq(memoryMerges.ownerUserId, owner),
          eq(memoryMerges.targetMemoryId, chain.memoryId),
        ),
      );
    expect(merges.every((merge) => merge.status === "undone")).toBe(true);
  });

  test("a provenance-only edit still blocks the undo with a 409, and nothing is lost", async () => {
    const owner = await makeOwner("chain-prov");
    const bot = await makeBot("chain-prov-bot");
    const chain = await makeChain(owner, bot);
    await store().undoMerge(owner, chain.secondMergeId);

    await database
      .update(personalMemories)
      .set({ provenance: "editada pela pessoa so na proveniencia" })
      .where(eq(personalMemories.id, chain.memoryId));

    const result = await store().undoMerge(owner, chain.firstMergeId);
    const row = await readMemory(chain.memoryId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-provenance-edit",
        result,
        content: row?.content,
        provenance: row?.provenance,
      }),
    );
    expect(result).toMatchObject({
      kind: "conflict",
      reason: "memory_modified",
    });
    expect(row?.provenance).toBe("editada pela pessoa so na proveniencia");
    expect(row?.content).toBe(chain.mergedOnceContent);
  });

  test("a content edit that changes the merged value blocks the undo; editing back to the same value is a harmless no-op", async () => {
    const owner = await makeOwner("chain-content");
    const bot = await makeBot("chain-content-bot");
    const chain = await makeChain(owner, bot);
    await store().undoMerge(owner, chain.secondMergeId);

    await store().update(owner, chain.memoryId, {
      content: "A frota norte mudou para manutencao a cada duas semanas",
    });
    const blocked = await store().undoMerge(owner, chain.firstMergeId);
    const afterBlocked = await readMemory(chain.memoryId);
    expect(blocked).toMatchObject({
      kind: "conflict",
      reason: "memory_modified",
    });
    expect(afterBlocked?.content).toContain("duas semanas");

    // Editing to the very value the merge wrote is not a change to lose. The undo may proceed.
    const owner2 = await makeOwner("chain-same");
    const bot2 = await makeBot("chain-same-bot");
    const chain2 = await makeChain(owner2, bot2);
    await store().undoMerge(owner2, chain2.secondMergeId);
    const current = await readMemory(chain2.memoryId);
    await store().update(owner2, chain2.memoryId, {
      content: current?.content ?? "",
    });
    const sameValue = await store().undoMerge(owner2, chain2.firstMergeId);
    const afterSame = await readMemory(chain2.memoryId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-same-value-edit",
        result: sameValue,
        content: afterSame?.content,
        reviewState: afterSame?.reviewState,
      }),
    );
    expect(sameValue).toMatchObject({ status: "undone" });
    expect(afterSame?.content).toBe(BASE);
    // The person's review action survives even when the undo restores the older text.
    expect(afterSame?.reviewState).toBe("edited");
  });

  test("the 409 reaches the HTTP route, and a double undo is idempotent", async () => {
    const owner = await makeOwner("chain-route");
    const bot = await makeBot("chain-route-bot");
    const chain = await makeChain(owner, bot);
    const routes = memoryRoutes(owner);

    const early = await routes.request(`/merges/${chain.firstMergeId}/undo`, {
      method: "POST",
    });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({
      reason: "newer_merge_exists",
    });

    expect(
      (
        await routes.request(`/merges/${chain.secondMergeId}/undo`, {
          method: "POST",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await routes.request(`/merges/${chain.firstMergeId}/undo`, {
          method: "POST",
        })
      ).status,
    ).toBe(200);
    const again = await routes.request(`/merges/${chain.firstMergeId}/undo`, {
      method: "POST",
    });
    expect(again.status).toBe(200);
    expect((await readMemory(chain.memoryId))?.content).toBe(BASE);
  });

  test("concurrent undo of two chained merges never reintroduces the newer fact", async () => {
    const owner = await makeOwner("chain-race");
    const bot = await makeBot("chain-race-bot");
    const chain = await makeChain(owner, bot);
    const [left, right] = await Promise.all([
      store().undoMerge(owner, chain.firstMergeId),
      store().undoMerge(owner, chain.secondMergeId),
    ]);
    const row = await readMemory(chain.memoryId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-chain-race",
        left,
        right,
        content: row?.content,
      }),
    );
    expect(row?.content).not.toContain("semanal");
    // Either both undos happened (base) or the first was refused and only the newer one undid.
    expect([BASE, chain.mergedOnceContent]).toContain(row?.content ?? "");
  });

  test("a person's essential mark is part of what the undo overwrites (observed, not assumed)", async () => {
    const owner = await makeOwner("chain-essential");
    const bot = await makeBot("chain-essential-bot");
    const chain = await makeChain(owner, bot);
    await store().undoMerge(owner, chain.secondMergeId);
    await store().update(owner, chain.memoryId, { essential: true });
    const before = await readMemory(chain.memoryId);
    const result = await store().undoMerge(owner, chain.firstMergeId);
    const after = await readMemory(chain.memoryId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-essential",
        result,
        beforeEssential: before?.essential,
        afterEssential: after?.essential,
      }),
    );
    // Safe expectation: undoing a content merge does not silently undo a later "essential" choice.
    expect(after?.essential).toBe(true);
  });

  test("undoing a merge for a memory the person already forgot does not claim to have restored it", async () => {
    const owner = await makeOwner("chain-forgotten");
    const bot = await makeBot("chain-forgotten-bot");
    const chain = await makeChain(owner, bot);
    await store().undoMerge(owner, chain.secondMergeId);
    await store().remove(owner, chain.memoryId);
    const result = await store().undoMerge(owner, chain.firstMergeId);
    const row = await readMemory(chain.memoryId);
    console.info(
      JSON.stringify({
        type: "ataque-vn-undo-forgotten",
        result,
        deletedAt: row?.deletedAt,
        content: row?.content,
      }),
    );
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.content).not.toBe(BASE);
    // Safe expectation: a forgotten memory cannot be reported as restored, because nothing was.
    // Either the undo refuses, or it restores the row. Returning `undone` while the row stays
    // deleted makes the audit trail say something the store did not do.
    expect(result).not.toMatchObject({ status: "undone" });
  });
});
