import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AuthenticatedActor } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { memoryMerges, personalMemories } from "../src/db/schema/memory";
import type { MemoryIngestion } from "../src/memory/ingestion";
import { createMemoryRoutes } from "../src/memory/routes";
import { createMemoryStore } from "../src/memory/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `sentinel-68-mem-${randomUUID()}`;
const owners: string[] = [];
const bots: string[] = [];

const BASE = "Frota norte usa caminhao diesel na manutencao trimestral";
const MONTHLY = "Frota norte usa caminhao diesel na manutencao mensal";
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

describe("Sentinel 68 — undoMerge preserves essential and rejects forgotten memories (#747)", () => {
  test("undoMerge preserves essential mark set by the person after the merge", async () => {
    const owner = await makeOwner("essential");
    const bot = await makeBot("essential-bot");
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
    const merged = await memoryStore.formMemory(owner, {
      agentId: bot,
      content: MONTHLY,
      sourceApp: "Docs",
    });
    expect(merged.mergeId).toBeTruthy();

    await memoryStore.update(owner, first.id, { essential: true });
    const undo = await memoryStore.undoMerge(owner, merged.mergeId!);
    expect(undo).toMatchObject({ status: "undone" });

    const after = await readMemory(first.id);
    expect(after?.content).toBe(BASE);
    expect(after?.essential).toBe(true);
  });

  test("undoMerge on an already forgotten memory returns 409 already_forgotten without marking merge undone", async () => {
    const owner = await makeOwner("forgotten");
    const bot = await makeBot("forgotten-bot");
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
    const merged = await memoryStore.formMemory(owner, {
      agentId: bot,
      content: MONTHLY,
      sourceApp: "Docs",
    });
    expect(merged.mergeId).toBeTruthy();

    await memoryStore.remove(owner, first.id);

    const routes = memoryRoutes(owner);
    const response = await routes.request(`/merges/${merged.mergeId}/undo`, {
      method: "POST",
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      reason: string;
      message?: string;
      messageEn?: string;
    };
    expect(body).toMatchObject({ reason: "already_forgotten" });
    expect(body.message).toContain("já foi esquecida");
    expect(body.messageEn).toContain("already forgotten");

    const [mergeRow] = await database
      .select()
      .from(memoryMerges)
      .where(eq(memoryMerges.id, merged.mergeId!));
    expect(mergeRow?.status).toBe("applied");
  });
});
