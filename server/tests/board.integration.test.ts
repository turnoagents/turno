import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AgentActor } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import { createBoardRoutes } from "../src/board/routes";
import { createBoardStart } from "../src/board/start";
import { createBoardStore } from "../src/board/store";
import { boardTools } from "../src/board/tools";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  boardItems,
  botTasks,
  channels,
  projectAgents,
  projects,
  users,
} from "../src/db/schema";
import { createTaskStore } from "../src/tasks/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The Backlog against PostgreSQL: the routes a person calls, the tools a Bot calls, and the one
 * transaction that turns a card into a task.
 *
 * The channel store, the task store and the board store are the real ones. The Bot's turn is the
 * only fake, because what it does with the ask is the model's business and the queue's; what this
 * file proves is who may write what, what a start creates, and that the scope rules refuse where
 * the design says they refuse.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `board-${randomUUID()}`;
const madeUsers: string[] = [];
const madeAgents: string[] = [];
const madeProjects: string[] = [];
const madeChannels: string[] = [];

const profileStore = {
  list: async () => [],
  get: async (_actor: AgentActor, id: string) => ({ id }),
  getWithin: async (_tx: unknown, _actor: AgentActor, id: string) => ({ id }),
} as never;
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const taskStore = createTaskStore(database);
const boardStore = createBoardStore(database, taskStore);

const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

/** What each start asked the queue to run, in order. */
const queued: { ownerUserId: string; taskId: string; text: string }[] = [];
const boardStart = createBoardStart({
  database,
  board: boardStore,
  channels: channelStore,
  tasks: taskStore,
  actorFor,
  queueTurn: async (ownerUserId, taskId, text) => {
    queued.push({ ownerUserId, taskId, text });
  },
  agentVisible: async (_ownerUserId, agentId) => madeAgents.includes(agentId),
});

afterEach(async () => {
  if (queued.length > 0) queued.length = 0;
  for (const channelId of madeChannels.splice(0))
    await database.delete(channels).where(eq(channels.id, channelId));
  for (const projectId of madeProjects.splice(0))
    await database.delete(projects).where(eq(projects.id, projectId));
  for (const agentId of madeAgents.splice(0))
    await database.delete(agents).where(eq(agents.id, agentId));
  for (const userId of madeUsers.splice(0))
    await database.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await database.$client.close();
});

async function person() {
  const id = `${prefix}-person-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Board Person" });
  madeUsers.push(id);
  return id;
}

async function bot(): Promise<string> {
  const id = `${prefix}-bot-${randomUUID()}`;
  await database
    .insert(agents)
    .values({ id, name: id, type: "built_in", configuration: {} });
  await database.insert(agentProfiles).values({
    agentId: id,
    ownerUserId: null,
    title: "Tester",
    roleDescription: "Tests the board.",
    avatarSeed: id,
    visibility: "public",
  });
  madeAgents.push(id);
  return id;
}

async function project(name = "Board Project"): Promise<string> {
  const id = `project_${randomUUID()}`;
  await database.insert(projects).values({ id, name: `${prefix}-${name}` });
  madeProjects.push(id);
  return id;
}

async function roster(projectId: string, agentIds: string[]) {
  if (agentIds.length === 0) return;
  await database
    .insert(projectAgents)
    .values(agentIds.map((agentId) => ({ projectId, agentId })))
    .onConflictDoNothing();
}

function app() {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", async (context, next) => {
    context.set("actor", await actorFor(context.req.header("x-user") ?? ""));
    await next();
  });
  const mounted = new Hono<{ Variables: AppVariables }>();
  mounted.route(
    "/api/board",
    createBoardRoutes(boardStore, boardStart, async (_c, next) => next()),
  );
  routes.route("/", mounted);
  return routes;
}

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await app().request(`/api/board${path}`, {
    method,
    headers: { "x-user": user, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    return { status: response.status, body: text };
  }
}

type Item = {
  id: string;
  title: string;
  bodyMd: string;
  projectId: string | null;
  priority: string;
  position: number;
  assigneeAgentId: string | null;
  createdByKind: string;
  createdById: string;
  taskId: string | null;
  startedAt: string | null;
  archivedAt: string | null;
};

async function itemOf(response: { body: unknown }): Promise<Item> {
  return response.body as Item;
}

describe("the board's Backlog", () => {
  test("creates a card at the end of the Backlog and lists it", async () => {
    const owner = await person();

    const first = await call(owner, "POST", "/items", {
      title: "  Revisar o texto  ",
      bodyMd: "Conferir o tom.",
      priority: "alta",
    });
    expect(first.status).toBe(201);
    const one = await itemOf(first);
    expect(one.title).toBe("Revisar o texto");
    expect(one.position).toBe(1);
    expect(one.priority).toBe("alta");
    expect(one.createdByKind).toBe("person");
    expect(one.createdById).toBe(owner);
    expect(one.projectId).toBeNull();

    const second = await itemOf(
      await call(owner, "POST", "/items", { title: "Segundo" }),
    );
    expect(second.position).toBe(2);

    const list = await call(owner, "GET", "/items");
    // The route has no bare list; the board itself is the read.
    const board = await call(owner, "GET", "");
    expect(list.status).toBe(404);
    expect(board.status).toBe(200);
    const backlog = (board.body as { backlog: Item[] }).backlog;
    expect(backlog.map((item) => item.title)).toEqual([
      "Revisar o texto",
      "Segundo",
    ]);
    expect((board.body as { backlogAvailable: boolean }).backlogAvailable).toBe(
      true,
    );
  });

  test("another person's card is not even there", async () => {
    const owner = await person();
    const other = await person();
    const card = await itemOf(
      await call(owner, "POST", "/items", { title: "Só minha" }),
    );

    expect(
      (await call(other, "PATCH", `/items/${card.id}`, { title: "x" })).status,
    ).toBe(404);
    expect(
      (await call(other, "POST", `/items/${card.id}/archive`)).status,
    ).toBe(404);
    expect((await call(other, "DELETE", `/items/${card.id}`)).status).toBe(404);
    expect((await call(other, "POST", `/items/${card.id}/start`)).status).toBe(
      404,
    );
    // And it is not in the other person's board.
    const theirs = await call(other, "GET", "");
    expect((theirs.body as { backlog: Item[] }).backlog).toEqual([]);
    // The owner's board still has it, unarchived.
    expect(
      ((await call(owner, "GET", "")).body as { backlog: Item[] }).backlog,
    ).toHaveLength(1);
  });

  test("filters by project: all, none and one", async () => {
    const owner = await person();
    const team = await project("Launch");
    await call(owner, "POST", "/items", { title: "Solto" });
    await call(owner, "POST", "/items", {
      title: "Do projeto",
      projectId: team,
    });

    const all = (await call(owner, "GET", "?projectId=all")).body as {
      backlog: Item[];
    };
    expect(all.backlog).toHaveLength(2);
    const none = (await call(owner, "GET", "?projectId=none")).body as {
      backlog: Item[];
    };
    expect(none.backlog.map((item) => item.title)).toEqual(["Solto"]);
    const only = (await call(owner, "GET", `?projectId=${team}`)).body as {
      backlog: Item[];
    };
    expect(only.backlog.map((item) => item.title)).toEqual(["Do projeto"]);
  });

  test("edits, reorders, archives and deletes", async () => {
    const owner = await person();
    const one = await itemOf(
      await call(owner, "POST", "/items", { title: "Um" }),
    );
    const two = await itemOf(
      await call(owner, "POST", "/items", { title: "Dois" }),
    );

    const edited = await itemOf(
      await call(owner, "PATCH", `/items/${one.id}`, {
        title: "Um, revisado",
        bodyMd: "Agora com corpo.",
        priority: "baixa",
      }),
    );
    expect(edited.title).toBe("Um, revisado");
    expect(edited.bodyMd).toBe("Agora com corpo.");
    expect(edited.priority).toBe("baixa");

    // Dragging swaps two positions; the order read back is the positions.
    await call(owner, "PATCH", `/items/${one.id}`, { position: two.position });
    await call(owner, "PATCH", `/items/${two.id}`, { position: one.position });
    const ordered = ((await call(owner, "GET", "")).body as { backlog: Item[] })
      .backlog;
    expect(ordered.map((item) => item.title)).toEqual(["Dois", "Um, revisado"]);

    const archived = await itemOf(
      await call(owner, "POST", `/items/${one.id}/archive`),
    );
    expect(archived.archivedAt).not.toBeNull();
    expect(
      ((await call(owner, "GET", "")).body as { backlog: Item[] }).backlog.map(
        (item) => item.title,
      ),
    ).toEqual(["Dois"]);

    expect((await call(owner, "DELETE", `/items/${two.id}`)).status).toBe(204);
    expect((await call(owner, "GET", "")).body as { backlog: Item[] }).toEqual({
      backlog: [],
      tasks: [],
      backlogAvailable: true,
    });
  });

  test("refuses a card with no title and a priority that does not exist", async () => {
    const owner = await person();
    expect((await call(owner, "POST", "/items", { title: "   " })).status).toBe(
      400,
    );
    expect(
      (
        await call(owner, "POST", "/items", {
          title: "x",
          priority: "inexistente",
        })
      ).status,
    ).toBe(400);
  });
});

describe("starting a card", () => {
  test("opens a conversation in the project, writes the task and queues the ask", async () => {
    const owner = await person();
    const worker = await bot();
    const team = await project();
    await roster(team, [worker]);
    const card = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Montar o relatório",
        bodyMd: "Com os números de outubro.",
        projectId: team,
        assigneeAgentId: worker,
      }),
    );

    const started = await call(owner, "POST", `/items/${card.id}/start`);
    expect(started.status).toBe(200);
    const body = started.body as {
      item: Item;
      taskId: string;
      channelId: string;
    };
    expect(body.item.taskId).toBe(body.taskId);
    expect(body.item.startedAt).not.toBeNull();

    // The card leaves the Backlog and reads as its task.
    const board = (await call(owner, "GET", "")).body as {
      backlog: Item[];
      tasks: {
        id: string;
        title: string;
        projectId: string | null;
        origin: string;
      }[];
    };
    expect(board.backlog).toEqual([]);
    expect(board.tasks.map((task) => task.id)).toContain(body.taskId);
    expect(board.tasks[0]?.origin).toBe("board");

    // The conversation is in the project and holds the Bot.
    const [channel] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, body.channelId));
    madeChannels.push(body.channelId);
    expect(channel?.projectId).toBe(team);

    // The ask is the card as written, and it was queued once.
    expect(queued).toHaveLength(1);
    expect(queued[0]?.text).toBe(
      "Montar o relatório\n\nCom os números de outubro.",
    );
  });

  test("a second start is refused and opens nothing", async () => {
    const owner = await person();
    const worker = await bot();
    const card = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Uma vez só",
        assigneeAgentId: worker,
      }),
    );
    const first = await call(owner, "POST", `/items/${card.id}/start`);
    expect(first.status).toBe(200);
    const channelId = (first.body as { channelId: string }).channelId;
    madeChannels.push(channelId);

    const again = await call(owner, "POST", `/items/${card.id}/start`);
    expect(again.status).toBe(400);
    expect(queued).toHaveLength(1);
  });

  test("refuses without an agent (400) and one that left the project (409)", async () => {
    const owner = await person();
    const inside = await bot();
    const team = await project();
    await roster(team, [inside]);

    const unassigned = await itemOf(
      await call(owner, "POST", "/items", { title: "Sem dono" }),
    );
    expect(
      (await call(owner, "POST", `/items/${unassigned.id}/start`)).status,
    ).toBe(400);

    // A card is written while the Bot is in the project, and the roster changes before anyone
    // starts it. That is the race the start guard is for; the write itself refuses the outsider.
    const card = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Com quem saiu",
        projectId: team,
        assigneeAgentId: inside,
      }),
    );
    await database
      .delete(projectAgents)
      .where(
        and(
          eq(projectAgents.projectId, team),
          eq(projectAgents.agentId, inside),
        ),
      );
    expect((await call(owner, "POST", `/items/${card.id}/start`)).status).toBe(
      409,
    );
    expect(queued).toHaveLength(0);
  });

  test("a Bot that does not exist never becomes a card", async () => {
    const owner = await person();
    const refused = await call(owner, "POST", "/items", {
      title: "Fantasma",
      assigneeAgentId: `${prefix}-ghost`,
    });
    expect(refused.status).toBe(400);
  });

  test("two starts at once open one task and one conversation", async () => {
    const owner = await person();
    const worker = await bot();
    const card = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Corrida",
        assigneeAgentId: worker,
      }),
    );
    const results = await Promise.all([
      call(owner, "POST", `/items/${card.id}/start`),
      call(owner, "POST", `/items/${card.id}/start`),
    ]);
    const started = results.filter((result) => result.status === 200);
    expect(started).toHaveLength(1);
    for (const result of started)
      madeChannels.push((result.body as { channelId: string }).channelId);
    expect(queued).toHaveLength(1);
    const rows = await database
      .select({ id: botTasks.id })
      .from(botTasks)
      .where(eq(botTasks.title, "Corrida"));
    expect(rows).toHaveLength(1);
  });

  test("a started card cannot be edited or deleted, only archived", async () => {
    const owner = await person();
    const worker = await bot();
    const card = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Começada",
        assigneeAgentId: worker,
      }),
    );
    const started = await call(owner, "POST", `/items/${card.id}/start`);
    madeChannels.push((started.body as { channelId: string }).channelId);

    expect(
      (await call(owner, "PATCH", `/items/${card.id}`, { title: "outra" }))
        .status,
    ).toBe(409);
    expect((await call(owner, "DELETE", `/items/${card.id}`)).status).toBe(400);
    expect(
      (await call(owner, "POST", `/items/${card.id}/archive`)).status,
    ).toBe(200);
  });
});

describe("the Bot's board tools", () => {
  function toolsFor(owner: string, agentId: string, company = false) {
    return new Map(
      boardTools({
        database,
        store: boardStore,
        ownerUserId: owner,
        agentId,
        company,
      }).map((tool) => [tool.name, tool]),
    );
  }

  /** A tool's answer: its JSON when it is one, and its refusal sentence when it refused. */
  async function run(
    tools: Map<string, { execute: (args: unknown) => Promise<string> }>,
    name: string,
    args: unknown,
  ) {
    const text = await tools.get(name)!.execute(args);
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { refusal: text } as Record<string, unknown>;
    }
  }

  test("writes as the Bot and leaves the person as the card's owner", async () => {
    const owner = await person();
    const worker = await bot();
    const tools = toolsFor(owner, worker);
    const created = await run(tools, "board_create", {
      title: "Levantar os números",
      bodyMd: "Do mês passado.",
      priority: "alta",
    });
    const item = created.card as Item;
    expect(item.createdByKind).toBe("agent");
    expect(item.createdById).toBe(worker);
    // The owner is the person's, so it appears on their board and nowhere else.
    const board = (await call(owner, "GET", "")).body as { backlog: Item[] };
    expect(board.backlog.map((entry) => entry.id)).toContain(item.id);
  });

  test("reads only the cards of projects it is in, and none of another person's", async () => {
    const owner = await person();
    const other = await person();
    const worker = await bot();
    const mine = await project("Mine");
    const elsewhere = await project("Elsewhere");
    await roster(mine, [worker]);
    const tools = toolsFor(owner, worker);

    const visible = await itemOf(
      await call(owner, "POST", "/items", {
        title: "No meu projeto",
        projectId: mine,
      }),
    );
    await call(owner, "POST", "/items", {
      title: "Em outro projeto",
      projectId: elsewhere,
    });
    await call(other, "POST", "/items", { title: "De outra pessoa" });
    const loose = await itemOf(
      await call(owner, "POST", "/items", { title: "Solto" }),
    );

    const listed = await run(tools, "board_list", {});
    const ids = (listed.cards as Item[]).map((entry) => entry.id);
    expect(ids).toContain(visible.id);
    expect(ids).toContain(loose.id);
    expect(ids).toHaveLength(2);

    const outside = await run(tools, "board_list", { projectId: elsewhere });
    expect(outside.cards).toBeUndefined();
    expect(String(outside.refusal)).toContain("not in that project");
  });

  test("a Bot outside a project cannot write into it", async () => {
    const owner = await person();
    const worker = await bot();
    const elsewhere = await project("Elsewhere");
    const tools = toolsFor(owner, worker);

    const refused = await run(tools, "board_create", {
      title: "De fora",
      projectId: elsewhere,
    });
    expect(String(refused.refusal)).toContain("not in that project");
  });

  test("edits and archives only what it wrote or was given", async () => {
    const owner = await person();
    const worker = await bot();
    const otherWorker = await bot();
    const mine = await project("Mine");
    await roster(mine, [worker, otherWorker]);
    const tools = toolsFor(owner, worker);

    const itsOwn = await itemOf(
      await run(tools, "board_create", { title: "Do Bot" }).then((result) => ({
        body: result.card,
      })),
    );
    const theirs = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Da pessoa",
        projectId: mine,
        assigneeAgentId: otherWorker,
      }),
    );

    const edited = await run(tools, "board_update", {
      id: itsOwn.id,
      title: "Do Bot, revisado",
      priority: "baixa",
    });
    expect((edited.card as Item).title).toBe("Do Bot, revisado");

    const refusedEdit = await run(tools, "board_update", {
      id: theirs.id,
      title: "não é meu",
    });
    expect(String(refusedEdit.refusal)).toContain("Couldn't find that item");

    const refusedArchive = await run(tools, "board_archive", { id: theirs.id });
    expect(String(refusedArchive.refusal)).toContain("Couldn't find that item");

    // Assigned to it: allowed.
    const assigned = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Para mim",
        projectId: mine,
        assigneeAgentId: worker,
      }),
    );
    const archived = await run(tools, "board_archive", { id: assigned.id });
    expect((archived.card as Item).archivedAt).not.toBeNull();
  });

  test("the company board accepts a person by name, filters and moves by TUR code", async () => {
    const owner = await person();
    const colleague = await person();
    await database
      .update(users)
      .set({ name: "Colega" })
      .where(eq(users.id, colleague));
    const worker = await bot();
    const outsider = await bot();
    const tools = toolsFor(owner, worker, true);

    const created = await run(tools, "board_create", {
      title: "Falar com o cliente",
      status: "todo",
      assignee: "Board Person",
      labels: ["cliente", "semana"],
      dueOn: "2026-11-20",
      estimate: 3,
    });
    const card = created.card as Item & {
      code: string;
      status: string;
      assignee: { kind: string; id: string };
      labels: string[];
      dueOn: string;
      estimate: number;
    };
    expect(card.code).toMatch(/^TUR-\d+$/);
    expect(card).toMatchObject({
      status: "todo",
      labels: ["cliente", "semana"],
      dueOn: "2026-11-20",
      estimate: 3,
      assignee: { kind: "person", id: owner },
    });

    const filtered = await run(tools, "board_list", {
      status: "todo",
      assignee: `person:${owner}`,
      label: "cliente",
    });
    expect((filtered.cards as Item[]).map((entry) => entry.id)).toContain(
      card.id,
    );

    const moved = await run(tools, "board_update", {
      id: card.code,
      status: "in_review",
    });
    expect((moved.card as { status?: string }).status).toBe("in_review");

    const refused = await run(toolsFor(owner, outsider, true), "board_update", {
      id: card.code,
      title: "não é meu",
    });
    expect(String(refused.refusal)).toContain("Couldn't find that item");
  });

  test("has no delete and no start", async () => {
    const owner = await person();
    const worker = await bot();
    const names = [...toolsFor(owner, worker).keys()];
    expect(names.sort()).toEqual([
      "board_archive",
      "board_create",
      "board_list",
      "board_update",
    ]);
  });
});

describe("the board's task columns", () => {
  test("a task carries the project of its conversation", async () => {
    const owner = await person();
    const worker = await bot();
    const team = await project();
    await roster(team, [worker]);
    const card = await itemOf(
      await call(owner, "POST", "/items", {
        title: "Com projeto",
        projectId: team,
        assigneeAgentId: worker,
      }),
    );
    const started = await call(owner, "POST", `/items/${card.id}/start`);
    madeChannels.push((started.body as { channelId: string }).channelId);

    const [row] = await database
      .select()
      .from(botTasks)
      .where(
        eq(
          botTasks.channelId,
          (started.body as { channelId: string }).channelId,
        ),
      );
    expect(row?.origin).toBe("board");

    const inProject = (await call(owner, "GET", `?projectId=${team}`)).body as {
      tasks: { projectId: string | null }[];
    };
    expect(inProject.tasks.every((task) => task.projectId === team)).toBe(true);
    const without = (await call(owner, "GET", "?projectId=none")).body as {
      tasks: unknown[];
    };
    expect(without.tasks).toEqual([]);
  });
});

describe("the database's own refusals", () => {
  test("a card's title and priority are constrained where the row is written", async () => {
    const owner = await person();
    const [row] = await database
      .insert(boardItems)
      .values({
        id: randomUUID(),
        ownerUserId: owner,
        title: "ok",
        bodyMd: "",
        createdByKind: "person",
        createdById: owner,
        priority: "alta",
        position: 1,
        seq: 999999,
      })
      .returning({ id: boardItems.id });
    expect(
      await database
        .delete(boardItems)
        .where(inArray(boardItems.id, [row!.id]))
        .returning({ id: boardItems.id }),
    ).toHaveLength(1);

    let refused = false;
    try {
      await database.insert(boardItems).values({
        id: randomUUID(),
        ownerUserId: owner,
        title: "",
        bodyMd: "",
        createdByKind: "person",
        createdById: owner,
        priority: "alta",
        position: 1,
        seq: 999998,
      });
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
  });
});
