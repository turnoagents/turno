import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import type { BoardAssigneeKind, BoardStatus } from "../db/schema/board";
import type { BoardStart } from "./start";
import type {
  BoardAssigneeChoice,
  BoardFilters,
  BoardProjectFilter,
  BoardStore,
} from "./store";
import {
  BoardAlreadyStartedError,
  type BoardItemFields,
  BoardItemNotFoundError,
  BoardNotOwnerError,
  BoardRefusedError,
  BoardScopeError,
  BoardStateConflictError,
  BoardWorkingError,
  MAX_BODY,
  MAX_LABEL,
  MAX_LABELS,
  MAX_TITLE,
  PRIORITIES,
  STATUSES,
} from "./types";

/** What the board route answers: the Backlog and the tasks, already filtered by project. */
export type BoardResponse = {
  backlog: Awaited<ReturnType<BoardStore["list"]>>;
  tasks: Awaited<ReturnType<BoardStore["tasks"]>>;
  backlogAvailable: true;
};

/**
 * `/api/board`: the Backlog beside the task board.
 *
 * THE PERSON'S OWN, as `/api/tasks` is. Another person's card answers 404, not 403, so a screen
 * cannot tell a card that exists from one that does not.
 *
 * `?projectId=all|none|<id>` filters both halves: the Backlog by the card's project, the tasks by
 * the project of each task's conversation. `all` is the default, which keeps a board that never
 * sends the parameter working.
 */
export function createBoardRoutes(
  store: BoardStore,
  start: BoardStart,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /**
   * Company mode: every member sees and edits the board. Solo: a card is its owner's. Absent (a
   * unit test), Solo.
   */
  company: () => Promise<boolean> = async () => false,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const jsonBodyLimit = bodyLimit({
    maxSize: MAX_BODY + 4_096,
    onError: (context) =>
      context.json({ error: "That text is too long for a task." }, 413),
  });
  // A card's body is Markdown and may be long. Only the attachment upload goes past it: that route
  // checks each file against the limit of its own type.
  routes.use("*", requireUser, async (context, next) => {
    if (
      context.req.method === "POST" &&
      /\/items\/[^/]+\/attachments$/.test(context.req.path)
    ) {
      await next();
      return;
    }
    return jsonBodyLimit(context, next);
  });
  routes.onError((error, context) => {
    if (error instanceof BoardItemNotFoundError)
      return context.json({ error: error.message }, 404);
    if (error instanceof BoardAlreadyStartedError)
      return context.json({ error: error.message }, 409);
    if (error instanceof BoardScopeError)
      return context.json({ error: error.message }, 409);
    if (error instanceof BoardNotOwnerError)
      return context.json({ error: error.message }, 403);
    if (error instanceof BoardStateConflictError)
      return context.json({ error: error.code, message: error.message }, 409);
    if (error instanceof BoardWorkingError)
      return context.json(
        { error: "agent_working", message: error.message },
        409,
      );
    if (error instanceof BoardRefusedError)
      return context.json({ error: error.message }, 400);
    console.error(
      JSON.stringify({
        type: "board-route-error",
        error: error.name,
        context: { route: context.req.path },
        timestamp: new Date().toISOString(),
      }),
    );
    return context.json({ error: "Couldn't load the board. Try again." }, 503);
  });

  const filterOf = (raw: string | null): BoardProjectFilter => {
    const value = raw?.trim();
    return !value ? "all" : value;
  };

  routes.get("/", async (context) => {
    const owner = context.var.actor.id;
    const filter = filterOf(context.req.query("projectId") ?? null);
    const [backlog, tasks] = await Promise.all([
      store.list(owner, filter),
      store.tasks(owner, filter),
    ]);
    return context.json<BoardResponse>({
      backlog,
      tasks,
      backlogAvailable: true,
    });
  });

  /**
   * The board's one read: every card, in its column, with the assignee and the linked task status
   * resolved. `GET /api/board` stays for the old screen.
   */
  routes.get("/cards", async (context) => {
    const filters: BoardFilters = {
      project: context.req.query("project") ?? null,
      q: context.req.query("q") ?? null,
      priority: context.req.query("priority") ?? null,
      label: context.req.query("label") ?? null,
      assignee: context.req.query("assignee") ?? null,
      status: context.req.query("status") ?? null,
    };
    return context.json({
      cards: await store.cards(context.var.actor.id, await company(), filters),
    });
  });

  routes.get("/assignees", async (context) =>
    context.json({
      assignees: await store.assignees(context.var.actor.id, await company()),
    }),
  );

  routes.get("/labels", async (context) =>
    context.json({
      labels: await store.labels(context.var.actor.id, await company()),
    }),
  );

  /** The fields a card may carry, read off a request body and nothing else. */
  const fieldsOf = (
    body: Record<string, unknown>,
  ): BoardItemFields & { title?: string } => {
    const fields: BoardItemFields = {};
    if (body.title !== undefined) {
      if (typeof body.title !== "string")
        throw new BoardRefusedError("Give the item a title.");
      fields.title = body.title.trim().slice(0, MAX_TITLE);
    }
    if (body.bodyMd !== undefined) {
      if (typeof body.bodyMd !== "string")
        throw new BoardRefusedError("The body must be text.");
      fields.bodyMd = body.bodyMd.slice(0, MAX_BODY);
    }
    if (body.priority !== undefined) {
      if (
        typeof body.priority !== "string" ||
        !PRIORITIES.includes(body.priority as never)
      )
        throw new BoardRefusedError("That priority does not exist.");
      fields.priority = body.priority as BoardItemFields["priority"];
    }
    if (body.status !== undefined) {
      if (
        typeof body.status !== "string" ||
        !STATUSES.includes(body.status as never)
      )
        throw new BoardRefusedError("That status does not exist.");
      fields.status = body.status as BoardStatus;
    }
    if (body.assigneeKind !== undefined) {
      if (
        body.assigneeKind !== null &&
        body.assigneeKind !== "agent" &&
        body.assigneeKind !== "person"
      )
        throw new BoardRefusedError("Escolha um responsável válido.");
      fields.assigneeKind = body.assigneeKind as BoardAssigneeKind | null;
    }
    if (body.assigneeId !== undefined) {
      if (body.assigneeId !== null && typeof body.assigneeId !== "string")
        throw new BoardRefusedError("Escolha um responsável válido.");
      fields.assigneeId = (body.assigneeId as string | null) || null;
    }
    // The screen's shape: `assignee: { kind, id } | null`. The flat pair is kept for callers that
    // already send it.
    if (body.assignee !== undefined) {
      if (body.assignee === null) {
        fields.assigneeKind = null;
        fields.assigneeId = null;
      } else {
        const choice = readAssignee(body.assignee);
        fields.assigneeKind = choice.kind;
        fields.assigneeId = choice.id;
      }
    }
    if (body.dueOn !== undefined) {
      if (body.dueOn !== null && typeof body.dueOn !== "string")
        throw new BoardRefusedError("Essa data não é válida.");
      fields.dueOn = (body.dueOn as string | null) || null;
    }
    if (body.estimate !== undefined) {
      if (
        body.estimate !== null &&
        (typeof body.estimate !== "number" ||
          !Number.isInteger(body.estimate) ||
          body.estimate < 0 ||
          body.estimate > 999)
      )
        throw new BoardRefusedError("Essa estimativa não é válida.");
      fields.estimate = body.estimate as number | null;
    }
    if (body.labels !== undefined) {
      if (
        !Array.isArray(body.labels) ||
        body.labels.some(
          (label) =>
            typeof label !== "string" ||
            label.trim().length === 0 ||
            label.trim().length > MAX_LABEL,
        ) ||
        body.labels.length > MAX_LABELS
      )
        throw new BoardRefusedError(
          `Use até ${MAX_LABELS} etiquetas de ${MAX_LABEL} caracteres.`,
        );
      fields.labels = (body.labels as string[]).map((label) => label.trim());
    }
    if (body.position !== undefined) {
      if (typeof body.position !== "number")
        throw new BoardRefusedError("That position is not a number.");
      fields.position = body.position;
    }
    if (body.assigneeAgentId !== undefined) {
      if (
        body.assigneeAgentId !== null &&
        typeof body.assigneeAgentId !== "string"
      )
        throw new BoardRefusedError("That agent does not exist.");
      fields.assigneeAgentId = (body.assigneeAgentId as string | null) || null;
    }
    if (body.projectId !== undefined) {
      if (body.projectId !== null && typeof body.projectId !== "string")
        throw new BoardRefusedError("That project does not exist.");
      fields.projectId = (body.projectId as string | null) || null;
    }
    return fields;
  };

  const readAssignee = (value: unknown): BoardAssigneeChoice => {
    const choice = value as { kind?: unknown; id?: unknown } | null;
    if (
      !choice ||
      (choice.kind !== "agent" && choice.kind !== "person") ||
      typeof choice.id !== "string" ||
      choice.id.length === 0
    )
      throw new BoardRefusedError("Escolha um responsável válido.");
    return { kind: choice.kind, id: choice.id };
  };

  const bodyOf = async (context: {
    req: { json: () => Promise<unknown> };
  }): Promise<Record<string, unknown>> => {
    const body = await context.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new BoardRefusedError("That item could not be saved.");
    return body as Record<string, unknown>;
  };

  /** The person wrote it: the card carries their own id and, when they name a Bot, that Bot. */
  routes.post("/items", async (context) => {
    const actor = context.var.actor;
    const body = await bodyOf(context);
    const fields = fieldsOf(body);
    if (!fields.title)
      return context.json({ error: "Give the item a title." }, 400);
    const inCompany = await company();
    const item = await store.create({
      ownerUserId: actor.id,
      title: fields.title,
      company: inCompany,
      ...(fields.bodyMd !== undefined ? { bodyMd: fields.bodyMd } : {}),
      ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
      ...(fields.status !== undefined ? { status: fields.status } : {}),
      ...(fields.assigneeKind !== undefined
        ? { assigneeKind: fields.assigneeKind }
        : {}),
      ...(fields.assigneeId !== undefined
        ? { assigneeId: fields.assigneeId }
        : {}),
      ...(fields.assigneeAgentId !== undefined
        ? { assigneeAgentId: fields.assigneeAgentId }
        : {}),
      ...(fields.dueOn !== undefined ? { dueOn: fields.dueOn } : {}),
      ...(fields.estimate !== undefined ? { estimate: fields.estimate } : {}),
      ...(fields.labels !== undefined ? { labels: fields.labels } : {}),
      ...(fields.projectId !== undefined
        ? { projectId: fields.projectId }
        : {}),
      createdByKind: "person",
      createdById: actor.id,
    });
    return context.json(
      { ...item, card: await store.card(actor.id, inCompany, item.id) },
      201,
    );
  });

  routes.patch("/items/:id", async (context) => {
    const body = await bodyOf(context);
    const fields = fieldsOf(body);
    if (Object.keys(fields).length === 0)
      return context.json({ error: "No item fields to save." }, 400);
    const inCompany = await company();
    const item = await store.update(
      context.var.actor.id,
      inCompany,
      context.req.param("id"),
      fields,
    );
    return context.json({
      ...item,
      card: await store.card(context.var.actor.id, inCompany, item.id),
    });
  });

  /** Column and assignee in one call, for a drop on the board. */
  routes.post("/items/:id/move", async (context) => {
    const body = await bodyOf(context);
    if (typeof body.status !== "string")
      throw new BoardRefusedError("That status does not exist.");
    const assignee =
      body.assignee === undefined
        ? undefined
        : body.assignee === null
          ? null
          : readAssignee(body.assignee);
    const inCompany = await company();
    const item = await store.move(
      context.var.actor.id,
      inCompany,
      context.req.param("id"),
      {
        status: body.status,
        ...(typeof body.beforeId === "string"
          ? { beforeId: body.beforeId }
          : {}),
        ...(typeof body.afterId === "string" ? { afterId: body.afterId } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
      },
    );
    return context.json({
      ...item,
      card: await store.card(context.var.actor.id, inCompany, item.id),
    });
  });

  routes.post("/items/:id/archive", async (context) => {
    const item = await store.archive(
      context.var.actor.id,
      context.req.param("id"),
    );
    return context.json({
      ...item,
      card: await store.card(context.var.actor.id, await company(), item.id),
    });
  });

  routes.delete("/items/:id", async (context) => {
    await store.remove(context.var.actor.id, context.req.param("id"));
    return context.body(null, 204);
  });

  routes.post("/items/:id/start", async (context) => {
    const id = context.req.param("id");
    const result = await start.start(context.var.actor.id, id);
    return context.json({
      ...result,
      card: await store.card(context.var.actor.id, await company(), id),
    });
  });

  // ---- Tasks Stage 2 (#703): activity, comments, approve, request-changes, subtasks, deliveries

  routes.get("/items/:id/activity", async (context) => {
    const page = await store.listActivity(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
      {
        cursor: context.req.query("cursor") ?? null,
        limit: context.req.query("limit") ?? null,
      },
    );
    return context.json(page);
  });

  routes.post("/items/:id/attachments", async (context) => {
    const formData = await context.req.formData().catch(() => null);
    if (!formData) {
      return context.json(
        { error: 'Send the file as multipart form data under a "file" field.' },
        400,
      );
    }
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return context.json(
        { error: 'Attach a file under the "file" field.' },
        400,
      );
    }
    const outcome = await store.uploadAttachment(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
      {
        name: file.name,
        declaredType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      },
    );
    if (!outcome.ok) {
      return context.json({ error: outcome.error }, outcome.status);
    }
    return context.json({ attachment: outcome.attachment }, 201);
  });

  routes.get("/items/:id/attachments/:attachmentId", async (context) => {
    const outcome = await store.readAttachment(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
      context.req.param("attachmentId"),
    );
    if (!outcome.ok) {
      return context.json({ error: outcome.error }, outcome.status);
    }
    return context.body(outcome.body, 200, outcome.headers);
  });

  routes.post("/items/:id/comments", async (context) => {
    const body = await bodyOf(context);
    const rawText = body.bodyMd !== undefined ? body.bodyMd : body.text;
    const result = await store.addComment(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
      rawText,
      body.attachmentIds,
    );
    return context.json(result, 201);
  });

  routes.post("/items/:id/approve", async (context) => {
    const result = await store.approve(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
    );
    return context.json(result);
  });

  routes.post("/items/:id/request-changes", async (context) => {
    const body = await bodyOf(context);
    const rawText = body.text !== undefined ? body.text : body.bodyMd;
    const result = await store.requestChanges(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
      rawText,
      body.attachmentIds,
    );
    return context.json(result);
  });

  routes.get("/items/:id/subtasks", async (context) => {
    const result = await store.listSubtasks(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
    );
    return context.json(result);
  });

  routes.get("/items/:id/deliveries", async (context) => {
    const result = await store.listDeliveries(
      context.var.actor.id,
      await company(),
      context.req.param("id"),
    );
    return context.json(result);
  });

  return routes;
}
