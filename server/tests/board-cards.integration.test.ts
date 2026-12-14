import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import { createBoardRoutes } from "../src/board/routes";
import { createBoardStart } from "../src/board/start";
import { createBoardStore } from "../src/board/store";
import { boardTools } from "../src/board/tools";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agents,
  boardItems,
  botTasks,
  channels,
  users,
} from "../src/db/schema";
import { createTaskStore } from "../src/tasks/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();

const actorFor = async (id: string): Promise<AuthenticatedActor> => ({
  id,
  email: `${id}@example.test`,
  role: "user",
});

const profileStore = {
  list: async () => [],
  get: async (_actor: AuthenticatedActor, id: string) => ({ id }),
  getWithin: async (_tx: unknown, _actor: AuthenticatedActor, id: string) => ({
    id,
  }),
} as never;

describe.skipIf(!configured)("the board's cards (#229)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const taskStore = createTaskStore(database);
  const boardStore = createBoardStore(database, taskStore);
  const channelStore = createChannelStore(
    database,
    profileStore,
    createThreadIdentity("board-cards-test"),
  );
  const prefix = `cards-${randomUUID()}`;
  const madeUsers: string[] = [];
  const madeAgents: string[] = [];
  const madeChannels: string[] = [];
  let company = false;
  const queued: string[] = [];

  const boardStart = createBoardStart({
    database,
    board: boardStore,
    channels: channelStore,
    tasks: taskStore,
    actorFor,
    queueTurn: async (_owner, taskId) => {
      queued.push(taskId);
    },
    agentVisible: async (_owner, agentId) => madeAgents.includes(agentId),
  });

  async function person(name = "Board Person") {
    const id = `${prefix}-person-${randomUUID()}`;
    await database
      .insert(users)
      .values({ id, email: `${id}@example.test`, name });
    madeUsers.push(id);
    return id;
  }

  async function bot() {
    const id = `${prefix}-bot-${randomUUID()}`;
    await database.insert(agents).values({
      id,
      name: "Agente do quadro",
      type: "built_in",
      configuration: {},
    });
    madeAgents.push(id);
    return id;
  }

  async function taskFor(
    owner: string,
    agentId: string,
    options: { old?: boolean } = {},
  ) {
    const channelId = `${prefix}-channel-${randomUUID()}`;
    await database.insert(channels).values({
      id: channelId,
      name: "Conversa do cartão",
      description: "",
    });
    madeChannels.push(channelId);
    const id = `${prefix}-task-${randomUUID()}`;
    await database.insert(botTasks).values({
      id,
      ownerUserId: owner,
      agentId,
      channelId,
      title: "Tarefa do cartão",
      origin: "board",
      ...(options.old ? { createdAt: new Date(Date.now() - 120_000) } : {}),
    });
    return { id, channelId };
  }

  function app() {
    const routes = new Hono<{ Variables: AppVariables }>();
    routes.use("*", async (context, next) => {
      context.set("actor", await actorFor(context.req.header("x-user") ?? ""));
      await next();
    });
    routes.route(
      "/api/board",
      createBoardRoutes(
        boardStore,
        boardStart,
        async (_c, next) => next(),
        async () => company,
      ),
    );
    return routes;
  }

  async function call(
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ) {
    const response = await app().request(`/api/board${path}`, {
      method,
      headers: { "x-user": user, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
    };
  }

  beforeAll(() => {
    company = false;
  });

  afterAll(async () => {
    for (const channelId of madeChannels)
      await database.delete(channels).where(eq(channels.id, channelId));
    for (const agentId of madeAgents)
      await database.delete(agents).where(eq(agents.id, agentId));
    for (const userId of madeUsers)
      await database.delete(users).where(eq(users.id, userId));
    await database.$client.close();
  });

  test("a card carries TUR-n, labels, date, estimate, priority and a resolved assignee", async () => {
    const owner = await person("Ana");
    const worker = await bot();
    const created = await call(owner, "POST", "/items", {
      title: "Preparar a proposta",
      bodyMd: "Com o escopo e o preço.",
      priority: "urgente",
      assigneeKind: "agent",
      assigneeId: worker,
      dueOn: "2026-11-30",
      estimate: 5,
      labels: ["proposta", "cliente"],
      status: "todo",
    });
    expect(created.status).toBe(201);
    const card = await call(owner, "GET", "/cards");
    expect(card.status).toBe(200);
    const first = ((
      card.body as { cards?: Array<Record<string, unknown>> } | null
    )?.cards ?? [])[0];
    expect(first?.code).toMatch(/^TUR-\d+$/);
    expect(first).toMatchObject({
      title: "Preparar a proposta",
      shared: false,
      status: "todo",
      priority: "urgente",
      dueOn: "2026-11-30",
      estimate: 5,
      labels: ["proposta", "cliente"],
      taskStatus: null,
      commentCount: 0,
      link: null,
    });
    expect(first?.assignee).toMatchObject({
      kind: "agent",
      id: worker,
      name: "Agente do quadro",
    });

    const filtered = await call(owner, "GET", "/cards?label=cliente");
    expect(
      ((filtered.body as { cards?: unknown[] } | null)?.cards ?? []).length,
    ).toBe(1);
    const byAssignee = await call(
      owner,
      "GET",
      `/cards?assignee=agent:${worker}`,
    );
    expect(
      ((byAssignee.body as { cards?: unknown[] } | null)?.cards ?? []).length,
    ).toBe(1);
  });

  test("twenty creates at once get twenty different TUR codes", async () => {
    const owner = await person();
    const items = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        boardStore.create({
          ownerUserId: owner,
          title: `Concorrente ${index + 1}`,
          createdByKind: "person",
          createdById: owner,
        }),
      ),
    );
    const cards = await Promise.all(
      items.map((item) => boardStore.card(owner, false, item.id)),
    );
    const codes = new Set(cards.map((card) => card.code));
    expect(items).toHaveLength(20);
    expect(codes.size).toBe(20);
    expect(cards.every((card) => card.seq > 0)).toBe(true);
  });

  test("PATCH validates labels and dates and keeps a started card's title and body", async () => {
    const owner = await person();
    const worker = await bot();
    const item = await call(owner, "POST", "/items", {
      title: "Cartão",
      bodyMd: "Corpo",
      assigneeKind: "agent",
      assigneeId: worker,
    });
    const id = (item.body as { id: string }).id;

    expect(
      (
        await call(owner, "PATCH", `/items/${id}`, {
          labels: ["a", "b", "c", "d", "e", "f"],
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(owner, "PATCH", `/items/${id}`, { dueOn: "2026-02-31" }))
        .status,
    ).toBe(400);
    expect(
      (await call(owner, "PATCH", `/items/${id}`, { estimate: -1 })).status,
    ).toBe(400);

    const task = await taskFor(owner, worker);
    await database
      .update(boardItems)
      .set({
        taskId: task.id,
        status: "in_progress",
        assigneeKind: "agent",
        assigneeId: worker,
      })
      .where(eq(boardItems.id, id));
    expect(
      (await call(owner, "PATCH", `/items/${id}`, { title: "Outro" })).status,
    ).toBe(409);
    expect(
      (await call(owner, "PATCH", `/items/${id}`, { estimate: 8 })).status,
    ).toBe(200);
  });

  test("move puts a card in a column, before a neighbour and on another assignee", async () => {
    const owner = await person();
    const other = await person("Bia");
    const a = await call(owner, "POST", "/items", { title: "A" });
    const b = await call(owner, "POST", "/items", { title: "B" });
    const idA = (a.body as { id: string }).id;
    const idB = (b.body as { id: string }).id;

    const moved = await call(owner, "POST", `/items/${idB}/move`, {
      status: "todo",
      beforeId: idA,
    });
    expect(moved.status).toBe(200);
    const cards = (await call(owner, "GET", "/cards")).body?.cards as Array<{
      id: string;
      status: string;
      assignee: unknown;
    }>;
    expect(cards.find((card) => card.id === idB)?.status).toBe("todo");

    company = true;
    const reassigned = await call(owner, "POST", `/items/${idB}/move`, {
      status: "in_review",
      assignee: { kind: "person", id: other },
    });
    expect(reassigned.status).toBe(200);
    const after = (await call(owner, "GET", "/cards")).body?.cards as Array<{
      id: string;
      assignee: { id: string } | null;
    }>;
    expect(after.find((card) => card.id === idB)?.assignee?.id).toBe(other);
    company = false;
  });

  test("a card whose agent is working cannot go back to Backlog or To do", async () => {
    const owner = await person();
    const worker = await bot();
    const task = await taskFor(owner, worker);
    const item = await call(owner, "POST", "/items", {
      title: "Trabalhando",
      assigneeKind: "agent",
      assigneeId: worker,
      status: "in_progress",
    });
    const id = (item.body as { id: string }).id;
    await database
      .update(boardItems)
      .set({ taskId: task.id, status: "in_progress" })
      .where(eq(boardItems.id, id));

    const refused = await call(owner, "POST", `/items/${id}/move`, {
      status: "backlog",
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: "agent_working" });
    const still = (await call(owner, "GET", "/cards")).body?.cards as Array<{
      id: string;
      status: string;
    }>;
    expect(still.find((card) => card.id === id)?.status).toBe("in_progress");
  });

  test("the task's resolved/reopened state moves the card, and GET follows it", async () => {
    const owner = await person();
    const worker = await bot();
    const task = await taskFor(owner, worker, { old: true });
    const item = await call(owner, "POST", "/items", {
      title: "Pronta",
      assigneeKind: "agent",
      assigneeId: worker,
      status: "in_progress",
    });
    const id = (item.body as { id: string }).id;
    await database
      .update(boardItems)
      .set({ taskId: task.id, status: "in_progress" })
      .where(eq(boardItems.id, id));

    await database
      .update(botTasks)
      .set({ resolvedAt: new Date() })
      .where(eq(botTasks.id, task.id));
    const done = (await call(owner, "GET", "/cards")).body?.cards as Array<{
      id: string;
      status: string;
      taskStatus: string;
    }>;
    expect(done.find((card) => card.id === id)).toMatchObject({
      status: "done",
      taskStatus: "resolved",
    });

    await database
      .update(botTasks)
      .set({ resolvedAt: null })
      .where(eq(botTasks.id, task.id));
    const reopened = (await call(owner, "GET", "/cards")).body?.cards as Array<{
      id: string;
      status: string;
    }>;
    expect(reopened.find((card) => card.id === id)?.status).toBe("in_review");
  });

  test("Solo is the owner's; in Company only a shared card is everyone's", async () => {
    const owner = await person();
    const other = await person();

    company = false;
    const privateItem = await call(owner, "POST", "/items", {
      title: "Só minha",
    });
    const privateId = (privateItem.body as { id: string }).id;
    expect(
      (privateItem.body as { card: { shared: boolean } }).card.shared,
    ).toBe(false);

    company = true;
    const sharedItem = await call(owner, "POST", "/items", {
      title: "Da empresa",
    });
    const sharedId = (sharedItem.body as { id: string }).id;
    expect((sharedItem.body as { card: { shared: boolean } }).card.shared).toBe(
      true,
    );

    const seen = (await call(other, "GET", "/cards")).body?.cards as Array<{
      id: string;
      status: string;
      shared: boolean;
    }>;
    expect(seen.find((card) => card.id === sharedId)).toMatchObject({
      shared: true,
    });
    expect(seen.some((card) => card.id === privateId)).toBe(false);

    expect(
      (await call(other, "PATCH", `/items/${sharedId}`, { priority: "baixa" }))
        .status,
    ).toBe(200);
    expect(
      (await call(other, "POST", `/items/${sharedId}/move`, { status: "todo" }))
        .status,
    ).toBe(200);
    expect(
      (await call(other, "PATCH", `/items/${privateId}`, { priority: "baixa" }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(other, "POST", `/items/${privateId}/move`, {
          status: "todo",
        })
      ).status,
    ).toBe(404);
    company = false;
  });

  test("a private card is out of another person's reach, and of their agent's", async () => {
    const owner = await person("Ana");
    const other = await person("Bia");
    const otherBot = await bot();

    company = false;
    const item = await call(owner, "POST", "/items", {
      title: "Particular da Ana",
      labels: ["particular-da-ana"],
    });
    const id = (item.body as { id: string }).id;
    const code = (item.body as { card: { code: string } }).card.code;

    company = true;
    await expect(boardStore.card(other, true, id)).rejects.toThrow();
    await expect(
      boardStore.update(other, true, id, { title: "x" }),
    ).rejects.toThrow();
    await expect(
      boardStore.move(other, true, id, { status: "todo" }),
    ).rejects.toThrow();
    expect(await boardStore.findByCode(other, true, code)).toBeNull();
    expect(await boardStore.labels(other, true)).not.toContain(
      "particular-da-ana",
    );

    const tools = boardTools({
      database,
      store: boardStore,
      ownerUserId: other,
      agentId: otherBot,
      company: true,
    });
    const listed = JSON.parse(
      (await tools.find((tool) => tool.name === "board_list")?.execute({})) ??
        "{}",
    ) as { cards?: Array<{ id: string }> };
    expect(listed.cards?.some((card) => card.id === id) ?? false).toBe(false);
    const refused = await tools
      .find((tool) => tool.name === "board_update")
      ?.execute({ id: code, title: "x" });
    expect(refused).toStartWith("Refused.");
    company = false;
  });

  test("assignees and labels are the ones in use", async () => {
    const owner = await person("Ana");
    const worker = await bot();
    await call(owner, "POST", "/items", {
      title: "Com etiquetas",
      labels: ["Urgente", "cliente"],
      assigneeKind: "agent",
      assigneeId: worker,
    });
    const assignees = (await call(owner, "GET", "/assignees")).body
      ?.assignees as Array<{ kind: string; id: string }>;
    expect(
      assignees.some((row) => row.kind === "agent" && row.id === worker),
    ).toBe(true);
    expect(
      assignees.some((row) => row.kind === "person" && row.id === owner),
    ).toBe(true);
    const labels = (await call(owner, "GET", "/labels")).body
      ?.labels as string[];
    expect(labels).toContain("Urgente");
    expect(labels).toContain("cliente");
    expect(new Set(labels.map((label) => label.toLowerCase())).size).toBe(
      labels.length,
    );
  });

  test("check-in tasks without a card get one from the migration backfill", async () => {
    // The migration's insert is idempotent; running it again on a task that has no card is the
    // same path a deployment takes once, and proves the shape the board reads.
    const owner = await person();
    const worker = await bot();
    const task = await taskFor(owner, worker);
    await database
      .update(botTasks)
      .set({ origin: "check_in", resolvedAt: null })
      .where(eq(botTasks.id, task.id));
    const [before] = await database
      .select({ id: boardItems.id })
      .from(boardItems)
      .where(eq(boardItems.taskId, task.id));
    expect(before).toBeUndefined();

    // The same SELECT the migration runs, against this database.
    await database.execute(
      `WITH missing AS (
        SELECT t."id", t."owner_user_id", t."agent_id", t."title", coalesce(t."why", '') AS "why",
               t."resolved_at", t."created_at", c."project_id",
               row_number() OVER (ORDER BY t."created_at", t."id") AS n
        FROM "bot_tasks" t
        LEFT JOIN "channels" c ON c."id" = t."channel_id"
        WHERE t."origin" = 'check_in'
          AND NOT EXISTS (SELECT 1 FROM "board_items" b WHERE b."task_id" = t."id")
      ), maxseq AS (SELECT coalesce(max("seq"), 0) AS m FROM "board_items")
      INSERT INTO "board_items" (
        "id", "owner_user_id", "project_id", "title", "body_md", "created_by_kind", "created_by_id",
        "assignee_agent_id", "assignee_kind", "assignee_id", "status", "priority", "position",
        "task_id", "started_at", "seq", "labels", "created_at", "updated_at"
      )
      SELECT gen_random_uuid()::text, m."owner_user_id", m."project_id", m."title", m."why",
             'agent', m."agent_id", m."agent_id", 'agent', m."agent_id",
             CASE WHEN m."resolved_at" IS NOT NULL THEN 'done' ELSE 'in_progress' END,
             'media', 1, m."id", m."created_at", mx.m + m.n, '{}'::text[], m."created_at", m."created_at"
      FROM missing m CROSS JOIN maxseq mx`,
    );
    const [row] = await database
      .select()
      .from(boardItems)
      .where(eq(boardItems.taskId, task.id));
    expect(row).toMatchObject({
      ownerUserId: owner,
      status: "in_progress",
      assigneeKind: "agent",
      assigneeId: worker,
      createdByKind: "agent",
    });
  });
});
