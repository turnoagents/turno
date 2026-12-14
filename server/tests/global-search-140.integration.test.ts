import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  routines,
  users,
} from "../src/db/schema";
import { personalMemories } from "../src/db/schema/memory";
import { createGlobalSearchRoutes } from "../src/search/routes";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);

const hashOf = (text: string) =>
  createHash("sha256").update(Buffer.from(text)).digest("hex");

db("global search (#837) — isolation, unaccent and attack resilience", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono<{ Variables: AppVariables }>;
  const userA = `gs-user-a-${suite}`;
  const userB = `gs-user-b-${suite}`;
  const botAtlas = `gs-bot-atlas-${suite}`;
  const botIris = `gs-bot-iris-${suite}`;
  const chanAOld = `gs-chan-a-old-${suite}`;
  const chanADeleted = `gs-chan-a-del-${suite}`;
  const chanBPrivate = `gs-chan-b-priv-${suite}`;
  const routineA = `gs-routine-a-${suite}`;
  const routineB = `gs-routine-b-${suite}`;
  const memoryA = `gs-mem-a-${suite}`;
  const memoryADeleted = `gs-mem-a-del-${suite}`;
  const memoryB = `gs-mem-b-${suite}`;

  const asActor: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const id = context.req.header("x-test-user") ?? userA;
    context.set("actor", {
      id,
      email: `${id}@example.test`,
      role: "user",
    });
    await next();
  };

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);

    await database.insert(users).values([
      { id: userA, email: `${userA}@example.test`, name: "Alice" },
      { id: userB, email: `${userB}@example.test`, name: "Bruno" },
    ]);
    await database.insert(agents).values([
      { id: botAtlas, name: "Atlas", type: "built_in", configuration: {} },
      { id: botIris, name: "Iris", type: "built_in", configuration: {} },
    ]);

    await database.insert(channels).values([
      {
        id: chanAOld,
        name: "Planejamento",
        title: "Orçamento Q4 antigo",
        summary: "Discussão de orçamento fora da sidebar",
        description: "old",
        createdAt: new Date("2025-01-10T10:00:00Z"),
        lastMessageAt: new Date("2025-01-12T10:00:00Z"),
      },
      {
        id: chanADeleted,
        name: "Apagada",
        title: "Orçamento apagado",
        description: "deleted",
        deletedAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: chanBPrivate,
        name: "Secreto B",
        title: "Orçamento confidencial de Bruno",
        description: "private",
      },
    ]);

    await database.insert(channelMemberships).values([
      { channelId: chanAOld, userId: userA },
      { channelId: chanADeleted, userId: userA },
      { channelId: chanBPrivate, userId: userB },
    ]);

    await database.insert(channelAgents).values([
      { channelId: chanAOld, agentId: botAtlas },
      { channelId: chanBPrivate, agentId: botIris },
    ]);

    await database.insert(attachments).values([
      {
        channelId: chanAOld,
        uploadedBy: userA,
        deliveredAgentId: botAtlas,
        name: "relatorio-orçamento-2026.pdf",
        mimeType: "application/pdf",
        sizeBytes: 120,
        bytes: Buffer.from("%PDF-1.4 userA"),
        attachedAt: new Date("2026-05-10T10:00:00Z"),
        sha256: hashOf(`userA-pdf-${suite}`),
        kind: "pdf",
      },
      {
        channelId: chanAOld,
        uploadedBy: userA,
        name: "orçamento-rascunho-nao-enviado.pdf",
        mimeType: "application/pdf",
        sizeBytes: 40,
        bytes: Buffer.from("%PDF-1.4 staged"),
        attachedAt: null,
        sha256: hashOf(`userA-staged-${suite}`),
        kind: "pdf",
      },
      {
        channelId: chanBPrivate,
        uploadedBy: userB,
        deliveredAgentId: botIris,
        name: "orçamento-secreto-bruno.pdf",
        mimeType: "application/pdf",
        sizeBytes: 120,
        bytes: Buffer.from("%PDF-1.4 userB"),
        attachedAt: new Date("2026-05-11T10:00:00Z"),
        sha256: hashOf(`userB-pdf-${suite}`),
        kind: "pdf",
      },
    ]);

    await database.insert(routines).values([
      {
        id: routineA,
        ownerUserId: userA,
        agentId: botAtlas,
        channelId: chanAOld,
        title: "Revisão semanal de orçamento",
        instruction: "Consolidar despesas e revisar a operação",
        cron: "0 9 * * 1",
        timezone: "America/Sao_Paulo",
        enabled: true,
      },
      {
        id: routineB,
        ownerUserId: userB,
        agentId: botIris,
        channelId: chanBPrivate,
        title: "Revisão de orçamento do Bruno",
        instruction: "Segredo financeiro do usuário B",
        cron: "0 9 * * 2",
        timezone: "America/Sao_Paulo",
        enabled: true,
      },
    ]);

    await database.insert(personalMemories).values([
      {
        id: memoryA,
        ownerUserId: userA,
        formedByAgentId: botAtlas,
        formedBy: "bot",
        content:
          "Prefere aprovar o orçamento trimestral de operação na segunda.",
        provenance: "conversation",
        enabled: true,
      },
      {
        id: memoryADeleted,
        ownerUserId: userA,
        formedByAgentId: botAtlas,
        formedBy: "bot",
        content: "Orçamento antigo já esquecido.",
        provenance: "conversation",
        enabled: true,
        deletedAt: new Date("2026-02-01T00:00:00Z"),
      },
      {
        id: memoryB,
        ownerUserId: userB,
        formedByAgentId: botIris,
        formedBy: "bot",
        content: "Orçamento pessoal secreto do usuário B.",
        provenance: "conversation",
        enabled: true,
      },
    ]);

    app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/search",
      createGlobalSearchRoutes({ database, requireUser: asActor }),
    );
  });

  afterAll(async () => {
    await database
      .delete(personalMemories)
      .where(inArray(personalMemories.id, [memoryA, memoryADeleted, memoryB]));
    await database
      .delete(routines)
      .where(inArray(routines.id, [routineA, routineB]));
    await database
      .delete(channels)
      .where(inArray(channels.id, [chanAOld, chanADeleted, chanBPrivate]));
    await database.delete(users).where(inArray(users.id, [userA, userB]));
    await database
      .delete(agents)
      .where(inArray(agents.id, [botAtlas, botIris]));
    await database.$client.close();
  });

  const search = async (params: string, actor = userA) => {
    const response = await app.request(`/api/search${params}`, {
      headers: { "x-test-user": actor },
    });
    const body = (await response.json()) as Record<string, unknown>;
    return { response, body };
  };

  test("finds old conversations, delivered files, routines and memories with pt-BR unaccent", async () => {
    const { response, body } = await search("?q=orcamento");
    expect(response.status).toBe(200);

    const foundChannels = body.channels as Array<{ id: string }>;
    const foundFiles = body.files as Array<{ name: string; channelId: string }>;
    const foundRoutines = body.routines as Array<{ id: string }>;
    const foundMemories = body.memories as Array<{ id: string }>;

    expect(foundChannels.map((c) => c.id)).toEqual([chanAOld]);
    expect(foundFiles.map((f) => f.name)).toEqual([
      "relatorio-orçamento-2026.pdf",
    ]);
    expect(foundRoutines.map((r) => r.id)).toEqual([routineA]);
    expect(foundMemories.map((m) => m.id)).toEqual([memoryA]);
  });

  test("strictly isolates actor B from actor A across all four categories", async () => {
    const resB = await search("?q=orcamento", userB);
    expect(resB.response.status).toBe(200);

    const channelsB = resB.body.channels as Array<{ id: string }>;
    const filesB = resB.body.files as Array<{ name: string }>;
    const routinesB = resB.body.routines as Array<{ id: string }>;
    const memoriesB = resB.body.memories as Array<{ id: string }>;

    expect(channelsB.map((c) => c.id)).toEqual([chanBPrivate]);
    expect(filesB.map((f) => f.name)).toEqual(["orçamento-secreto-bruno.pdf"]);
    expect(routinesB.map((r) => r.id)).toEqual([routineB]);
    expect(memoriesB.map((m) => m.id)).toEqual([memoryB]);

    // Explicitly verify zero leakage of A's unique terms to B.
    const probeB = await search("?q=operacao", userB);
    expect(probeB.response.status).toBe(200);
    expect(probeB.body).toEqual({
      channels: [],
      files: [],
      routines: [],
      memories: [],
    });
  });

  test("empty query returns empty lists without scanning", async () => {
    const empty = await search("?q=%20%20");
    expect(empty.response.status).toBe(200);
    expect(empty.body).toEqual({
      channels: [],
      files: [],
      routines: [],
      memories: [],
    });
  });

  test("wildcards (%, _) and SQL injection payloads neither crash nor leak data", async () => {
    const payloads = [
      "%",
      "_",
      "%%",
      "' OR '1'='1",
      "'; DROP TABLE channels; --",
      "\"'\\; SELECT * FROM personal_memories --",
    ];
    for (const payload of payloads) {
      const { response, body } = await search(
        `?q=${encodeURIComponent(payload)}`,
        userB,
      );
      expect(response.status).toBe(200);
      expect(body).toEqual({
        channels: [],
        files: [],
        routines: [],
        memories: [],
      });
    }
  });

  test("validates limit and query length strictly", async () => {
    expect((await search("?q=orcamento&limit=0")).response.status).toBe(400);
    expect((await search("?q=orcamento&limit=-1")).response.status).toBe(400);
    expect((await search("?q=orcamento&limit=abc")).response.status).toBe(400);

    // Ceiling respected without error when limit exceeds 20.
    const capped = await search("?q=orcamento&limit=999999");
    expect(capped.response.status).toBe(200);
    expect((capped.body.channels as unknown[]).length).toBeLessThanOrEqual(20);

    // Overlong q (> 200 chars) rejected cleanly with 400.
    const tooLong = await search(`?q=${"a".repeat(201)}`);
    expect(tooLong.response.status).toBe(400);
  });
});
