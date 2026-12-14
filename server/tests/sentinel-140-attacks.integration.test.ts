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
  routineRuns,
  routines,
  users,
} from "../src/db/schema";
import { personalMemories } from "../src/db/schema/memory";
import { createLibraryRoutes } from "../src/library/routes";
import { createGlobalSearchRoutes } from "../src/search/routes";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/**
 * Sentinel — adversarial review of #837 (global search, `GET /api/search`).
 *
 * Attacks the two things that can hurt a person here: another person's data coming back, and input
 * that crashes the endpoint. Every fixture is per-suite and removed in `afterAll`.
 *
 * The last test is a CONTRACT test, not a security one: the app sends the file's whole name as the
 * Library `q` when a search hit is opened, and the Library refuses `q` over 120 characters while a
 * stored filename may be 255 bytes. It is written to expect the working behaviour so the failure is
 * the proof.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);
const hashOf = (text: string) =>
  createHash("sha256").update(Buffer.from(text)).digest("hex");

const LONG_FILE_NAME = `orcamento-${"a".repeat(140)}.pdf`;

db("sentinel #837 — global search attacks", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono<{ Variables: AppVariables }>;

  const userA = `s140-a-${suite}`;
  const userB = `s140-b-${suite}`;
  const userC = `s140-c-${suite}`;
  const botA1 = `s140-bot-a1-${suite}`;
  const botA2 = `s140-bot-a2-${suite}`;
  const botB = `s140-bot-b-${suite}`;

  const chShared = `s140-ch-shared-${suite}`;
  const chB = `s140-ch-b-${suite}`;
  const chRemoved = `s140-ch-removed-${suite}`;
  const chDeleted = `s140-ch-deleted-${suite}`;
  const chArchived = `s140-ch-archived-${suite}`;
  const chNoAgent = `s140-ch-no-agent-${suite}`;
  const chAOnly = `s140-ch-a-only-${suite}`;
  const chRunRoom = `s140-ch-run-room-${suite}`;

  const routineA = `s140-routine-a-${suite}`;
  const routineB = `s140-routine-b-${suite}`;
  const routineAOrphan = `s140-routine-a-orphan-${suite}`;

  const memA = `s140-mem-a-${suite}`;
  const memAOff = `s140-mem-a-off-${suite}`;
  const memASuperseded = `s140-mem-a-sup-${suite}`;
  const memADeleted = `s140-mem-a-del-${suite}`;
  const memB = `s140-mem-b-${suite}`;

  const sameBytes = hashOf(`same-bytes-${suite}`);
  const fileSharedName = "orcamento-final.pdf";
  const fileBName = "segredo-bruno.pdf";

  const asActor: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const id = context.req.header("x-test-user") ?? userA;
    context.set("actor", { id, email: `${id}@example.test`, role: "user" });
    await next();
  };

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);

    await database.insert(users).values([
      { id: userA, email: `${userA}@example.test`, name: "Alice" },
      { id: userB, email: `${userB}@example.test`, name: "Bruno" },
      { id: userC, email: `${userC}@example.test`, name: "Carla" },
    ]);
    await database.insert(agents).values([
      { id: botA1, name: "Bot A1", type: "built_in", configuration: {} },
      { id: botA2, name: "Bot A2", type: "built_in", configuration: {} },
      { id: botB, name: "Bot B", type: "built_in", configuration: {} },
    ]);
    await database.insert(channels).values([
      {
        id: chShared,
        name: "shared",
        title: "Orçamento compartilhado A",
        description: "A only",
        lastMessageAt: new Date("2026-05-01T10:00:00Z"),
      },
      {
        id: chB,
        name: "b-private",
        title: "Orçamento secreto de B",
        description: "B only",
        lastMessageAt: new Date("2026-05-02T10:00:00Z"),
      },
      {
        id: chRemoved,
        name: "removed",
        title: "Orçamento do removido C",
        description: "A and C, C removed",
        lastMessageAt: new Date("2026-04-01T10:00:00Z"),
      },
      {
        id: chDeleted,
        name: "deleted",
        title: "Orçamento de canal apagado",
        description: "deleted",
        deletedAt: new Date("2026-06-01T00:00:00Z"),
        lastMessageAt: new Date("2026-06-01T10:00:00Z"),
      },
      {
        id: chArchived,
        name: "archived",
        title: "Orçamento arquivado",
        description: "archived",
        archivedAt: new Date("2026-03-01T00:00:00Z"),
        lastMessageAt: new Date("2026-03-02T10:00:00Z"),
      },
      {
        id: chNoAgent,
        name: "no-agent",
        title: "Orçamento sem agente",
        description: "no agents",
        lastMessageAt: new Date("2026-02-01T10:00:00Z"),
      },
      {
        id: chAOnly,
        name: "a-other",
        title: "Segredo particular de A",
        description: "second A conversation",
        lastMessageAt: new Date("2026-01-01T10:00:00Z"),
      },
      {
        id: chRunRoom,
        name: "Bot A1",
        description: "Private agent channel.",
        archivedAt: new Date("2026-07-01T00:00:00Z"),
        lastMessageAt: new Date("2026-07-01T10:00:00Z"),
      },
    ]);
    await database.insert(channelMemberships).values([
      { channelId: chShared, userId: userA },
      { channelId: chB, userId: userB },
      { channelId: chRemoved, userId: userA },
      { channelId: chRemoved, userId: userC },
      { channelId: chDeleted, userId: userA },
      { channelId: chArchived, userId: userA },
      { channelId: chNoAgent, userId: userA },
      { channelId: chAOnly, userId: userA },
      { channelId: chRunRoom, userId: userA },
    ]);
    // Carla is removed from the conversation before the attack: no membership row remains.
    await database
      .delete(channelMemberships)
      .where(inArray(channelMemberships.userId, [userC]));

    await database.insert(channelAgents).values([
      { channelId: chShared, agentId: botA1 },
      { channelId: chShared, agentId: botA2 },
      { channelId: chB, agentId: botB },
      { channelId: chRunRoom, agentId: botA1 },
    ]);

    await database.insert(attachments).values([
      {
        channelId: chShared,
        uploadedBy: userA,
        deliveredAgentId: botA1,
        name: fileSharedName,
        mimeType: "application/pdf",
        sizeBytes: 120,
        bytes: Buffer.from("%PDF shared"),
        attachedAt: new Date("2026-05-01T10:00:00Z"),
        sha256: sameBytes,
        kind: "pdf",
      },
      {
        // Same bytes, another person's conversation, a LATER date: the representative must not
        // become this row for Alice.
        channelId: chB,
        uploadedBy: userB,
        deliveredAgentId: botB,
        name: fileBName,
        mimeType: "application/pdf",
        sizeBytes: 120,
        bytes: Buffer.from("%PDF b"),
        attachedAt: new Date("2026-05-03T10:00:00Z"),
        sha256: sameBytes,
        kind: "pdf",
      },
      {
        // Same bytes again, in a channel Alice can no longer see, with the LATEST date.
        channelId: chDeleted,
        uploadedBy: userA,
        deliveredAgentId: null,
        name: "orcamento-canal-apagado.pdf",
        mimeType: "application/pdf",
        sizeBytes: 120,
        bytes: Buffer.from("%PDF deleted"),
        attachedAt: new Date("2026-06-01T10:00:00Z"),
        sha256: sameBytes,
        kind: "pdf",
      },
      {
        channelId: chShared,
        uploadedBy: userA,
        deliveredAgentId: null,
        name: "orcamento-rascunho.pdf",
        mimeType: "application/pdf",
        sizeBytes: 40,
        bytes: Buffer.from("%PDF staged"),
        attachedAt: null,
        sha256: hashOf(`staged-${suite}`),
        kind: "pdf",
      },
      {
        channelId: chRemoved,
        uploadedBy: userA,
        deliveredAgentId: null,
        name: "orcamento-membro-removido.pdf",
        mimeType: "application/pdf",
        sizeBytes: 50,
        bytes: Buffer.from("%PDF removed"),
        attachedAt: new Date("2026-04-01T10:00:00Z"),
        sha256: hashOf(`removed-${suite}`),
        kind: "pdf",
      },
      {
        channelId: chShared,
        uploadedBy: userA,
        deliveredAgentId: null,
        name: "orcamento-antigo-sem-hash.pdf",
        mimeType: "application/pdf",
        sizeBytes: 60,
        bytes: Buffer.from("%PDF legacy"),
        attachedAt: new Date("2026-03-01T10:00:00Z"),
        sha256: null,
        kind: "pdf",
      },
      {
        // A filename the upload route accepts (255 UTF-8 bytes), longer than Library's q cap.
        channelId: chShared,
        uploadedBy: userA,
        deliveredAgentId: null,
        name: LONG_FILE_NAME,
        mimeType: "application/pdf",
        sizeBytes: 70,
        bytes: Buffer.from("%PDF long"),
        attachedAt: new Date("2026-02-01T10:00:00Z"),
        sha256: hashOf(`long-${suite}`),
        kind: "pdf",
      },
    ]);

    await database.insert(routines).values([
      {
        id: routineA,
        ownerUserId: userA,
        agentId: botA1,
        channelId: chShared,
        title: "Orçamento semanal A",
        instruction: "Consolidar despesas",
        cron: "0 9 * * 1",
        timezone: "America/Sao_Paulo",
        enabled: true,
      },
      {
        id: routineB,
        ownerUserId: userB,
        agentId: botB,
        channelId: chB,
        title: "Orçamento do B",
        instruction: "Segredo do Bruno",
        cron: "0 9 * * 2",
        timezone: "America/Sao_Paulo",
        enabled: true,
      },
      {
        id: routineAOrphan,
        ownerUserId: userA,
        agentId: botA1,
        channelId: chDeleted,
        title: "Orçamento em canal apagado",
        instruction: "Rotina órfã",
        cron: "0 9 * * 3",
        timezone: "America/Sao_Paulo",
        enabled: true,
      },
    ]);

    // The execution room a routine firing leaves behind: archived at creation, named after its Bot,
    // and referenced by the run row (#327).
    await database.insert(routineRuns).values({
      id: `s140-run-${suite}`,
      routineId: routineA,
      executionChannelId: chRunRoom,
      status: "succeeded",
      startedAt: new Date("2026-07-01T09:55:00Z"),
      finishedAt: new Date("2026-07-01T10:00:00Z"),
    });

    await database.insert(personalMemories).values([
      {
        id: memA,
        ownerUserId: userA,
        formedByAgentId: botA1,
        formedBy: "bot",
        content: "Prefere orçamento em PDF.",
        provenance: "conversation",
        enabled: true,
      },
      {
        id: memAOff,
        ownerUserId: userA,
        formedByAgentId: botA1,
        formedBy: "bot",
        content: "Orçamento desligado.",
        provenance: "conversation",
        enabled: false,
      },
      {
        id: memASuperseded,
        ownerUserId: userA,
        formedByAgentId: botA1,
        formedBy: "bot",
        content: "Orçamento substituído.",
        provenance: "conversation",
        enabled: true,
        supersededAt: new Date("2026-02-01T00:00:00Z"),
      },
      {
        id: memADeleted,
        ownerUserId: userA,
        formedByAgentId: botA1,
        formedBy: "bot",
        content: "Orçamento esquecido.",
        provenance: "conversation",
        enabled: true,
        deletedAt: new Date("2026-02-01T00:00:00Z"),
      },
      {
        id: memB,
        ownerUserId: userB,
        formedByAgentId: botB,
        formedBy: "bot",
        content: "Orçamento secreto do Bruno.",
        provenance: "conversation",
        enabled: true,
      },
    ]);

    app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/search",
      createGlobalSearchRoutes({ database, requireUser: asActor }),
    );
    app.route(
      "/api/library",
      createLibraryRoutes({ database, requireUser: asActor }),
    );
  });

  afterAll(async () => {
    await database
      .delete(personalMemories)
      .where(
        inArray(personalMemories.id, [
          memA,
          memAOff,
          memASuperseded,
          memADeleted,
          memB,
        ]),
      );
    await database
      .delete(routines)
      .where(inArray(routines.id, [routineA, routineB, routineAOrphan]));
    await database
      .delete(channels)
      .where(
        inArray(channels.id, [
          chShared,
          chB,
          chRemoved,
          chDeleted,
          chArchived,
          chNoAgent,
          chAOnly,
          chRunRoom,
        ]),
      );
    await database
      .delete(users)
      .where(inArray(users.id, [userA, userB, userC]));
    await database
      .delete(agents)
      .where(inArray(agents.id, [botA1, botA2, botB]));
    await database.$client.close();
  });

  type SearchBody = {
    channels: Array<Record<string, unknown>>;
    files: Array<Record<string, unknown>>;
    routines: Array<Record<string, unknown>>;
    memories: Array<Record<string, unknown>>;
  };

  const search = async (params: string, actor = userA) => {
    const response = await app.request(`/api/search${params}`, {
      headers: { "x-test-user": actor },
    });
    const body = (await response.json()) as SearchBody;
    return { response, body };
  };
  const ids = (rows: Array<Record<string, unknown>>) =>
    rows.map((row) => String(row.id)).sort();
  const empty = {
    channels: [],
    files: [],
    routines: [],
    memories: [],
  };

  test("Alice sees only her four live conversations, with the right agents", async () => {
    const { response, body } = await search("?q=orcamento");
    expect(response.status).toBe(200);
    expect(ids(body.channels)).toEqual(
      [chShared, chRemoved, chArchived, chNoAgent].sort(),
    );
    // Por desenho, a busca inclui conversa arquivada (arquivar não é apagar) e NÃO inclui apagada.
    expect(ids(body.channels)).toContain(chArchived);
    expect(ids(body.channels)).not.toContain(chDeleted);
    expect(ids(body.channels)).not.toContain(chB);
    expect(ids(body.channels)).not.toContain(chAOnly);

    const shared = body.channels.find((row) => row.id === chShared);
    expect(shared?.agentIds).toEqual([botA1, botA2]);
    const noAgent = body.channels.find((row) => row.id === chNoAgent);
    expect(noAgent?.agentIds).toEqual([]);
  });

  test("a file with the same bytes in another person's conversation keeps each owner's metadata", async () => {
    const asA = (await search("?q=orcamento")).body;
    const fileA = asA.files.find((row) => row.id === `sha256:${sameBytes}`);
    expect(fileA).toMatchObject({
      name: fileSharedName,
      channelId: chShared,
      channelTitle: "Orçamento compartilhado A",
      agentId: botA1,
      agentName: "Bot A1",
    });
    expect(fileA?.name).not.toBe(fileBName);

    const asB = (await search("?q=orcamento", userB)).body;
    const fileB = asB.files.find((row) => row.id === `sha256:${sameBytes}`);
    expect(fileB).toMatchObject({
      name: fileBName,
      channelId: chB,
      channelTitle: "Orçamento secreto de B",
      agentId: botB,
    });
  });

  test("staged, deleted-channel, superseded and forgotten rows are absent", async () => {
    const { body } = await search("?q=orcamento");
    const names = body.files.map((row) => String(row.name));
    expect(names).not.toContain("orcamento-rascunho.pdf");
    expect(names).not.toContain("orcamento-canal-apagado.pdf");
    expect(ids(body.memories)).not.toContain(memASuperseded);
    expect(ids(body.memories)).not.toContain(memADeleted);
    // A memória desligada é do próprio dono e continua visível na aba "Desligadas": a busca a
    // devolve de propósito enquanto não houver filtro de `enabled` (observação, não vazamento).
    expect(ids(body.memories)).toContain(memAOff);
  });

  test("Bruno sees only Bruno's four categories", async () => {
    const { response, body } = await search("?q=orcamento", userB);
    expect(response.status).toBe(200);
    expect(ids(body.channels)).toEqual([chB]);
    expect(ids(body.files)).toEqual([`sha256:${sameBytes}`]);
    expect(ids(body.routines)).toEqual([routineB]);
    expect(ids(body.memories)).toEqual([memB]);
    expect(ids(body.channels)).not.toContain(chShared);
    expect(ids(body.memories)).not.toContain(memA);
  });

  test("a removed member sees nothing from that conversation", async () => {
    const { response, body } = await search("?q=orcamento", userC);
    expect(response.status).toBe(200);
    expect(body).toEqual(empty);
    const probe = await search(
      `?q=${encodeURIComponent("orcamento-membro-removido.pdf")}`,
      userC,
    );
    expect(probe.body).toEqual(empty);
  });

  test("a routine survives a deleted conversation without lending it to anyone", async () => {
    const { body } = await search("?q=orcamento");
    expect(ids(body.routines)).toEqual([routineA, routineAOrphan].sort());
    expect(ids(body.routines)).not.toContain(routineB);
  });

  test("[ACHADO] an archived routine run room is not a conversation result", async () => {
    const { response, body } = await search(
      `?q=${encodeURIComponent("Bot A1")}`,
    );
    expect(response.status).toBe(200);
    // chShared matches by participant, which is intended. The archived execution room that no list
    // shows must not come back as a conversation.
    expect(ids(body.channels)).not.toContain(chRunRoom);
  });

  test("an actor id that looks like SQL is a value, not a statement", async () => {
    const attackId = "' OR '1'='1";
    const { response, body } = await search("?q=orcamento", attackId);
    expect(response.status).toBe(200);
    expect(body).toEqual(empty);
    // The table is still there for the next test.
    const stillThere = await search("?q=orcamento");
    expect(stillThere.response.status).toBe(200);
    expect(ids(stillThere.body.channels)).toContain(chShared);
  });

  test("wildcards, quotes, control characters and SQL payloads return 200 without data", async () => {
    const payloads = [
      "%",
      "_",
      "%%",
      '"',
      "'",
      "\\",
      "--",
      "(",
      ")",
      "*",
      'a"b',
      "' OR '1'='1",
      "'; DROP TABLE channels; --",
      '" OR 1=1 --',
      "\u0001",
      "\u001f",
      "\u007f",
      "\u200b",
      "\u202e",
      "\u0000",
      "😀",
    ];
    for (const payload of payloads) {
      const { response, body } = await search(
        `?q=${encodeURIComponent(payload)}`,
      );
      expect(response.status).toBe(200);
      expect(body).toEqual(empty);
    }
    const probe = await search("?q=orcamento");
    expect(ids(probe.body.channels)).toContain(chShared);
  });

  test("a NUL in the middle separates terms instead of reaching SQL", async () => {
    const { response, body } = await search(
      `?q=${encodeURIComponent("orcamento\u0000segredo")}`,
    );
    expect(response.status).toBe(200);
    // Multi-word memory search is a broad OR by design; the second term must not reach Bruno.
    expect(ids(body.memories)).toContain(memA);
    expect(ids(body.memories)).not.toContain(memB);
  });

  test("query length is 200 code units, and emoji do not bypass it", async () => {
    expect((await search(`?q=${"a".repeat(200)}`)).response.status).toBe(200);
    expect((await search(`?q=${"a".repeat(201)}`)).response.status).toBe(400);
    expect((await search(`?q=${"😀".repeat(100)}`)).response.status).toBe(200);
    expect((await search(`?q=${"😀".repeat(101)}`)).response.status).toBe(400);
    expect(
      (await search(`?q=${encodeURIComponent("x".repeat(200))}`)).response
        .status,
    ).toBe(200);
  });

  test("limit accepts only the documented shapes and caps at 20", async () => {
    for (const value of [
      "0",
      "-1",
      "abc",
      "1.0",
      "1e1",
      "0x10",
      "%20",
      "%20%20",
      "１",
      "999999999999999999999999",
    ]) {
      const { response } = await search(`?q=orcamento&limit=${value}`);
      expect(response.status).toBe(400);
    }
    // `+` is a space in a form-encoded URL, and the route trims before validating: intentional.
    const plus = await search("?q=orcamento&limit=+1");
    expect(plus.response.status).toBe(200);
    expect(plus.body.channels.length).toBe(1);
    for (const value of ["01", "1", "%201%20", "999999"]) {
      const { response, body } = await search(`?q=orcamento&limit=${value}`);
      expect(response.status).toBe(200);
      expect(body.channels.length).toBeLessThanOrEqual(
        value === "999999" ? 20 : 1,
      );
    }
  });

  test("duplicate q and limit keep the first value", async () => {
    const { response, body } = await search(
      "?q=orcamento&q=segredo&limit=1&limit=999",
    );
    expect(response.status).toBe(200);
    expect(body.channels.length).toBe(1);
    expect(ids(body.channels)).not.toContain(chAOnly);
  });

  test("missing q is empty and POST is not served", async () => {
    const none = await search("");
    expect(none.response.status).toBe(200);
    expect(none.body).toEqual(empty);
    const post = await app.request("/api/search?q=orcamento", {
      method: "POST",
      headers: { "x-test-user": userA },
    });
    expect([404, 405]).toContain(post.status);
  });

  test("parallel requests from two actors never cross", async () => {
    const calls: Array<Promise<{ response: Response; body: SearchBody }>> = [];
    for (let index = 0; index < 8; index++) {
      calls.push(search("?q=orcamento", userA));
      calls.push(search("?q=orcamento", userB));
    }
    const results = await Promise.all(calls);
    for (const [index, result] of results.entries()) {
      expect(result.response.status).toBe(200);
      if (index % 2 === 0) {
        expect(ids(result.body.channels)).not.toContain(chB);
        expect(ids(result.body.memories)).not.toContain(memB);
      } else {
        expect(ids(result.body.channels)).not.toContain(chShared);
        expect(ids(result.body.memories)).not.toContain(memA);
      }
    }
  });

  test("response exposes only the documented fields", async () => {
    const { body } = await search("?q=orcamento");
    const keys = (row: Record<string, unknown> | undefined) =>
      row ? Object.keys(row).sort() : [];
    expect(keys(body.channels[0])).toEqual(
      [
        "agentIds",
        "createdAt",
        "id",
        "lastMessageAt",
        "name",
        "opening",
        "summary",
      ].sort(),
    );
    expect(keys(body.files[0])).toEqual(
      [
        "agentId",
        "agentName",
        "channelId",
        "channelTitle",
        "id",
        "kind",
        "lastSeenAt",
        "mimeType",
        "name",
        "size",
      ].sort(),
    );
    expect(keys(body.routines[0])).toEqual(
      [
        "agentId",
        "agentName",
        "channelId",
        "enabled",
        "id",
        "instruction",
        "title",
        "updatedAt",
      ].sort(),
    );
    expect(keys(body.memories[0])).toEqual(
      [
        "agentId",
        "agentName",
        "content",
        "enabled",
        "id",
        "provenance",
        "updatedAt",
      ].sort(),
    );
  });

  test("[ACHADO] a file hit opens: the Library must accept the name the search sends", async () => {
    const { body } = await search("?q=orcamento");
    const longHit = body.files.find((row) => row.name === LONG_FILE_NAME);
    expect(longHit).toBeTruthy();
    // This is what the app puts in `/library?file=...&q=<name>` for that hit.
    const destination = `/api/library?q=${encodeURIComponent(String(longHit?.name))}`;
    const library = await app.request(destination, {
      headers: { "x-test-user": userA },
    });
    expect(library.status).toBe(200);
  });
});
