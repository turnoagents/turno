import { randomUUID } from "node:crypto";
import {
  extractSubtasksFromMessages,
  todoCounts,
} from "@openbot/shared/agent-todos";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "@openbot/shared/attachments";
import {
  type ApproveBoardItemResponse,
  type BoardDeliveriesResponse,
  type BoardEventActor,
  type BoardEventActorKind,
  type BoardEventAttachment,
  type BoardFailureReason,
  type BoardItemActivityPage,
  type BoardItemEvent,
  type BoardItemEventKind,
  type BoardSubtasksResponse,
  boardFailureMessage,
  type RequestBoardChangesResponse,
} from "@openbot/shared/board-stage2";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { emitInternalAutomationEvent } from "../automations/events";
import type { Database } from "../db/client";
import {
  agents,
  attachments,
  boardItemAttachments,
  boardItemEvents,
  boardItems,
  botTasks,
  channels,
  intelligenceChannelMappings,
  projectAgents,
  revokedAccess,
  users,
} from "../db/schema";
import type { BoardStatus } from "../db/schema/board";
import {
  attachmentObjectKey,
  deleteAttachmentObject,
  newAttachmentId,
  openAttachmentBody,
  putAttachmentObject,
  readAttachmentBytes,
} from "../files/attachment-storage";
import type { BlobStore } from "../files/blob-store";
import { kindOfStored } from "../files/kind";
import type { TaskPayload } from "../proactive/contracts";
import { TaskResolveConflict, type TaskStore } from "../tasks/store";
import type { TaskTurnAttachment } from "../tasks/turn";
import {
  boardAttachmentHeaders,
  isBoardAttachmentUuid,
  parseAttachmentIds,
  toBoardCommentAttachment,
  validateBoardAttachmentBytes,
} from "./attachments";
import {
  buildDeliveryItem,
  clampActivityLimit,
  decideApprove,
  decideRequestChanges,
  decodeActivityCursor,
  encodeActivityCursor,
  MAX_DELIVERIES,
  toEventAttachment,
  validateCommentText,
} from "./stage2-rules";
import {
  BoardAlreadyStartedError,
  type BoardAssignee,
  type BoardCardPayload,
  type BoardItemFields,
  BoardItemNotFoundError,
  type BoardItemPayload,
  BoardNotOwnerError,
  BoardRefusedError,
  BoardScopeError,
  BoardWorkingError,
  MAX_BODY,
  MAX_LABEL,
  MAX_LABELS,
  MAX_TITLE,
  type NewBoardItem,
  PRIORITIES,
  STATUSES,
} from "./types";

/** The project filter the URL and the route share: everything, the cards with no project, or one. */
export type BoardProjectFilter = "all" | "none" | (string & {});

/** A card with the project of the task's conversation, for the task columns of the board. */
export type BoardTask = TaskPayload & { projectId: string | null };

export type BoardFilters = {
  project?: string | null;
  q?: string | null;
  priority?: string | null;
  label?: string | null;
  assignee?: string | null;
  status?: string | null;
};

export type BoardAssigneeChoice = {
  kind: "agent" | "person";
  id: string;
};

export type BoardMoveInput = {
  status: string;
  beforeId?: string | null;
  afterId?: string | null;
  assignee?: BoardAssigneeChoice | null;
};

export type BoardStore = ReturnType<typeof createBoardStore>;

/** The owner's cards in Backlog order, with the ones already started and archived left out. */
const inBacklog = (owner: string) =>
  and(
    eq(boardItems.ownerUserId, owner),
    isNull(boardItems.taskId),
    isNull(boardItems.archivedAt),
  );

const projectMatches = (filter: BoardProjectFilter) =>
  filter === "all"
    ? undefined
    : filter === "none"
      ? isNull(boardItems.projectId)
      : eq(boardItems.projectId, filter);

/** What a card's status follows from the task it became. */
export function statusForTask(taskStatus: string | null): string | null {
  if (!taskStatus) return null;
  if (taskStatus === "resolved") return "done";
  if (taskStatus === "ready_for_review") return "in_review";
  if (taskStatus === "working" || taskStatus === "needs_input")
    return "in_progress";
  // A failed turn says nothing about the column the person put the card in.
  if (taskStatus === "failed") return null;
  return null;
}

const normalizeLabels = (labels: readonly string[]): string[] => {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const raw of labels) {
    if (typeof raw !== "string") continue;
    const label = raw.trim();
    if (!label) continue;
    if (label.length > MAX_LABEL)
      throw new BoardRefusedError(
        `Uma etiqueta pode ter no máximo ${MAX_LABEL} caracteres.`,
      );
    if (seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    output.push(label);
  }
  if (output.length > MAX_LABELS)
    throw new BoardRefusedError(
      `Um cartão pode ter no máximo ${MAX_LABELS} etiquetas.`,
    );
  return output;
};

const validDueOn = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month ?? 1) - 1 &&
    date.getUTCDate() === day
  );
};

/**
 * The board: one card per piece of work, in five columns, with the task it became beside it.
 *
 * IN COMPANY MODE every member sees and edits the shared cards; a card that is not shared is still
 * its owner's, because the board was private before company mode existed and a check-in card can
 * carry an app's subject. A new card in company mode is shared from the start. In Solo a card is its
 * owner's, and another person's card is a 404 (not a 403) so a screen cannot probe for one.
 * `owner_user_id` stays "who created it".
 */
/** How long an uploaded file waits for its comment, as in conversations. */
const STAGED_ATTACHMENT_MS = 24 * 60 * 60 * 1000;

export type BoardStage2Deps = {
  /** Reads a conversation's messages for `GET /api/board/items/:id/subtasks`. */
  readThreadMessages?: (input: {
    threadId: string;
    userId: string;
  }) => Promise<{ messages: unknown[] }>;
  /** Queues a follow-up turn in a task's conversation for `POST /api/board/items/:id/request-changes`. */
  queueFollowUp?: (
    ownerUserId: string,
    taskId: string,
    requestId: string,
    text: string,
    attachments?: readonly TaskTurnAttachment[],
  ) => Promise<boolean>;
  /** Optional object store shared with conversation attachments. */
  blobStore?: BlobStore;
};

export function createBoardStore(
  database: Database,
  tasks: Pick<TaskStore, "list" | "resolve" | "reopen">,
  stage2: BoardStage2Deps = {},
) {
  function record(row: typeof boardItems.$inferSelect): BoardItemPayload {
    return {
      id: row.id,
      title: row.title,
      bodyMd: row.bodyMd,
      projectId: row.projectId,
      priority: row.priority,
      position: row.position,
      assigneeAgentId: row.assigneeAgentId,
      createdByKind: row.createdByKind,
      createdById: row.createdById,
      taskId: row.taskId,
      startedAt: row.startedAt?.toISOString() ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  const visible = (actorId: string, company: boolean) =>
    company
      ? or(eq(boardItems.shared, true), eq(boardItems.ownerUserId, actorId))
      : eq(boardItems.ownerUserId, actorId);

  async function rowOf(actorId: string, company: boolean, id: string) {
    const [row] = await database
      .select()
      .from(boardItems)
      .where(
        and(
          ...(visible(actorId, company) ? [visible(actorId, company)] : []),
          eq(boardItems.id, id),
        ),
      )
      .limit(1);
    if (!row) throw new BoardItemNotFoundError();
    return row;
  }

  /**
   * The next `TUR-n` for the installation. A real sequence: `max(seq) + 1` gives two simultaneous
   * creates the same number, and two agents writing a card at once is the normal case.
   */
  const nextSeq = () => sql`nextval('board_items_seq_seq')`;

  async function assigneeFor(
    input: {
      kind?: string | null;
      id?: string | null;
    },
    projectId: string | null,
    actorId: string,
    company: boolean,
  ): Promise<{ kind: "agent" | "person"; id: string } | null> {
    const kind = input.kind ?? null;
    const id = input.id ?? null;
    if (kind === null && id === null) return null;
    if ((kind !== "agent" && kind !== "person") || !id)
      throw new BoardRefusedError("Escolha um responsável válido.");
    if (kind === "agent") {
      const [bot] = await database
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.id, id))
        .limit(1);
      if (!bot) throw new BoardRefusedError("Esse agente não existe.");
      if (projectId) {
        const [member] = await database
          .select({ agentId: projectAgents.agentId })
          .from(projectAgents)
          .where(
            and(
              eq(projectAgents.projectId, projectId),
              eq(projectAgents.agentId, id),
            ),
          )
          .limit(1);
        if (!member)
          throw new BoardScopeError(
            "Esse agente não está no projeto do cartão.",
          );
      }
      return { kind, id };
    }
    if (!company && id !== actorId)
      throw new BoardScopeError("Em Solo, o responsável só pode ser você.");
    const [person] = await database
      .select({ id: users.id })
      .from(users)
      .leftJoin(
        revokedAccess,
        sql`${revokedAccess.email} = lower(${users.email})`,
      )
      .where(and(eq(users.id, id), isNull(revokedAccess.email)))
      .limit(1);
    if (!person) throw new BoardRefusedError("Essa pessoa não está aqui.");
    return { kind, id };
  }

  function checked(fields: BoardItemFields): BoardItemFields {
    const output: BoardItemFields = {};
    if (fields.title !== undefined) {
      const title = fields.title.trim();
      if (!title) throw new BoardRefusedError("Give the item a title.");
      if (title.length > MAX_TITLE)
        throw new BoardRefusedError(
          `A title can be at most ${MAX_TITLE} characters.`,
        );
      output.title = title;
    }
    if (fields.bodyMd !== undefined) {
      if (fields.bodyMd.length > MAX_BODY)
        throw new BoardRefusedError(
          `The body can be at most ${MAX_BODY} characters.`,
        );
      output.bodyMd = fields.bodyMd;
    }
    if (fields.priority !== undefined) {
      if (!PRIORITIES.includes(fields.priority))
        throw new BoardRefusedError("That priority does not exist.");
      output.priority = fields.priority;
    }
    if (fields.status !== undefined) {
      if (!STATUSES.includes(fields.status))
        throw new BoardRefusedError("That status does not exist.");
      output.status = fields.status;
    }
    if (fields.position !== undefined) {
      if (!Number.isInteger(fields.position) || fields.position < 0)
        throw new BoardRefusedError("That position is not a number.");
      output.position = fields.position;
    }
    if (fields.labels !== undefined)
      output.labels = normalizeLabels(fields.labels);
    if (fields.estimate !== undefined) {
      if (
        fields.estimate !== null &&
        (!Number.isInteger(fields.estimate) ||
          fields.estimate < 0 ||
          fields.estimate > 999)
      )
        throw new BoardRefusedError("Essa estimativa não é válida.");
      output.estimate = fields.estimate;
    }
    if (fields.dueOn !== undefined) {
      if (fields.dueOn !== null && !validDueOn(fields.dueOn))
        throw new BoardRefusedError("Essa data não é válida.");
      output.dueOn = fields.dueOn;
    }
    if (fields.projectId !== undefined) output.projectId = fields.projectId;
    return output;
  }

  /** The people and agents a card may name, resolved for the payload. */
  async function assigneesById(
    rows: readonly (typeof boardItems.$inferSelect)[],
  ): Promise<Map<string, BoardAssignee>> {
    const agentIds = rows.flatMap((row) =>
      row.assigneeKind === "agent" && row.assigneeId ? [row.assigneeId] : [],
    );
    const personIds = rows.flatMap((row) =>
      row.assigneeKind === "person" && row.assigneeId ? [row.assigneeId] : [],
    );
    const known = new Map<string, BoardAssignee>();
    if (agentIds.length > 0) {
      for (const bot of await database
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(inArray(agents.id, [...new Set(agentIds)])))
        known.set(`agent:${bot.id}`, {
          kind: "agent",
          id: bot.id,
          name: bot.name,
          avatarSeed: bot.name,
        });
    }
    if (personIds.length > 0) {
      for (const person of await database
        .select({ id: users.id, name: users.name, image: users.image })
        .from(users)
        .where(inArray(users.id, [...new Set(personIds)])))
        known.set(`person:${person.id}`, {
          kind: "person",
          id: person.id,
          name: person.name ?? person.id,
          imageUrl: person.image,
          avatarSeed: person.name ?? person.id,
        });
    }
    return known;
  }

  /** The task statuses of every owner represented on the page, read once per owner. */
  async function taskStatuses(
    rows: readonly (typeof boardItems.$inferSelect)[],
  ): Promise<Map<string, string>> {
    const byOwner = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.taskId) continue;
      const list = byOwner.get(row.ownerUserId) ?? [];
      list.push(row.taskId);
      byOwner.set(row.ownerUserId, list);
    }
    const status = new Map<string, string>();
    await Promise.all(
      [...byOwner].map(async ([owner, taskIds]) => {
        const listed = await tasks.list(owner).catch(() => []);
        for (const task of listed)
          if (taskIds.includes(task.id))
            status.set(`${owner}:${task.id}`, task.status);
      }),
    );
    return status;
  }

  async function commentCountsByItem(
    itemIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (itemIds.length === 0) return new Map();
    const rows = await database
      .select({
        itemId: boardItemEvents.itemId,
        count: sql<number>`count(*)::int`,
      })
      .from(boardItemEvents)
      .where(
        and(
          inArray(boardItemEvents.itemId, [...new Set(itemIds)]),
          inArray(boardItemEvents.kind, ["person_comment", "agent_comment"]),
        ),
      )
      .groupBy(boardItemEvents.itemId);
    return new Map(rows.map((row) => [row.itemId, Number(row.count)]));
  }

  /**
   * Tells the automations that a card changed status. Every way a card moves says it (a drag, an
   * approval, a request for changes, the end of an agent's turn), or a routine would miss some.
   */
  function statusChanged(
    item: Pick<
      typeof boardItems.$inferSelect,
      | "id"
      | "projectId"
      | "assigneeAgentId"
      | "status"
      | "title"
      | "ownerUserId"
    >,
    target: BoardStatus,
  ) {
    if (item.status === target) return;
    emitInternalAutomationEvent({
      id: `task_status_${item.id}_${item.status}_${target}_${Date.now()}`,
      type: "task.status_changed",
      projectId: item.projectId ?? null,
      agentId: item.assigneeAgentId ?? null,
      fromStatus: item.status,
      toStatus: target,
      payload: {
        taskId: item.id,
        title: item.title,
        ownerUserId: item.ownerUserId,
      },
    });
  }

  function taskDeleted(
    item: Pick<
      typeof boardItems.$inferSelect,
      | "id"
      | "projectId"
      | "assigneeAgentId"
      | "status"
      | "title"
      | "ownerUserId"
    >,
  ) {
    emitInternalAutomationEvent({
      id: `task_deleted_${item.id}_${Date.now()}`,
      type: "task.deleted",
      projectId: item.projectId ?? null,
      agentId: item.assigneeAgentId ?? null,
      fromStatus: item.status,
      payload: {
        taskId: item.id,
        title: item.title,
        ownerUserId: item.ownerUserId,
      },
    });
  }

  async function recordEvent(
    executor: Pick<Database, "insert">,
    input: {
      itemId: string;
      kind: BoardItemEventKind;
      actorKind: BoardEventActorKind;
      actorId: string | null;
      bodyMd?: string | null;
      fromStatus?: BoardStatus | null;
      toStatus?: BoardStatus | null;
      attachments?: BoardEventAttachment[];
      failureReason?: BoardFailureReason | null;
      createdAt?: Date;
    },
  ): Promise<typeof boardItemEvents.$inferSelect> {
    const [inserted] = await executor
      .insert(boardItemEvents)
      .values({
        id: randomUUID(),
        itemId: input.itemId,
        kind: input.kind,
        actorKind: input.actorKind,
        actorId: input.actorId,
        bodyMd: input.bodyMd ?? null,
        fromStatus: input.fromStatus ?? null,
        toStatus: input.toStatus ?? null,
        attachments: input.attachments ?? [],
        failureReason: input.failureReason ?? null,
        createdAt: input.createdAt ?? new Date(),
      })
      .returning();
    if (!inserted) throw new BoardRefusedError("Could not record activity.");
    return inserted;
  }

  async function claimCommentAttachments(
    executor: Pick<Database, "update">,
    actorId: string,
    itemId: string,
    rawAttachmentIds: unknown,
    now: Date,
  ): Promise<(typeof boardItemAttachments.$inferSelect)[]> {
    let ids: string[];
    try {
      ids = parseAttachmentIds(rawAttachmentIds);
    } catch (error) {
      throw new BoardRefusedError(
        error instanceof Error ? error.message : "Invalid attachments.",
      );
    }
    if (ids.length === 0) return [];
    const claimed = await executor
      .update(boardItemAttachments)
      .set({ attachedAt: now })
      .where(
        and(
          inArray(boardItemAttachments.id, ids),
          eq(boardItemAttachments.itemId, itemId),
          eq(boardItemAttachments.uploadedBy, actorId),
          isNull(boardItemAttachments.attachedAt),
        ),
      )
      .returning();
    if (claimed.length !== ids.length) {
      throw new BoardRefusedError(
        "One or more attachments are no longer available.",
      );
    }
    const byId = new Map(claimed.map((row) => [row.id, row]));
    return ids
      .map((id) => byId.get(id))
      .filter((row): row is typeof boardItemAttachments.$inferSelect =>
        Boolean(row),
      );
  }

  /**
   * Where the conversation's copy of a card's file lives. In a bucket it is an object of its own:
   * deleting the conversation deletes its objects, and the card's file must outlive that.
   */
  async function channelCopyOf(
    row: typeof boardItemAttachments.$inferSelect,
    id: string,
  ) {
    if (row.storage !== "s3")
      return { bytes: row.bytes, storage: "postgres", storageKey: null };
    const bytes = await readAttachmentBytes(stage2.blobStore, {
      storage: "s3",
      storageKey: row.storageKey,
      bytes: null,
      sizeBytes: row.sizeBytes,
    }).catch(() => null);
    if (!stage2.blobStore || !bytes)
      throw new BoardRefusedError("Couldn't open that attachment. Try again.");
    return {
      bytes: null,
      ...(await putAttachmentObject(stage2.blobStore, id, bytes, row.mimeType)),
    };
  }

  async function eventPayloads(
    rows: readonly (typeof boardItemEvents.$inferSelect)[],
  ): Promise<BoardItemEvent[]> {
    if (rows.length === 0) return [];
    const agentIds = rows.flatMap((row) =>
      row.actorKind === "agent" && row.actorId ? [row.actorId] : [],
    );
    const personIds = rows.flatMap((row) =>
      row.actorKind === "person" && row.actorId ? [row.actorId] : [],
    );
    const actors = new Map<string, BoardEventActor>();
    if (agentIds.length > 0) {
      for (const bot of await database
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(inArray(agents.id, [...new Set(agentIds)])))
        actors.set(`agent:${bot.id}`, {
          kind: "agent",
          id: bot.id,
          name: bot.name,
          avatarSeed: bot.name,
        });
    }
    if (personIds.length > 0) {
      for (const person of await database
        .select({ id: users.id, name: users.name, image: users.image })
        .from(users)
        .where(inArray(users.id, [...new Set(personIds)])))
        actors.set(`person:${person.id}`, {
          kind: "person",
          id: person.id,
          name: person.name ?? person.id,
          imageUrl: person.image,
          avatarSeed: person.name ?? person.id,
        });
    }
    return rows.map((row) => {
      const actor: BoardEventActor =
        row.actorKind === "system"
          ? { kind: "system", id: null, name: "System" }
          : row.actorId
            ? (actors.get(`${row.actorKind}:${row.actorId}`) ?? {
                kind: row.actorKind,
                id: row.actorId,
                name: row.actorId,
              })
            : { kind: row.actorKind, id: null, name: "" };
      const failureReason = row.failureReason ?? null;
      const failureMessage = failureReason
        ? boardFailureMessage(failureReason)
        : null;
      return {
        id: row.id,
        itemId: row.itemId,
        kind: row.kind,
        actor,
        bodyMd: failureMessage ? failureMessage["pt-BR"] : row.bodyMd,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        attachments: Array.isArray(row.attachments) ? row.attachments : [],
        failureReason,
        failureMessage,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  async function cardPayload(
    row: typeof boardItems.$inferSelect,
    assignees: Map<string, BoardAssignee>,
    status: Map<string, string>,
    commentCounts: Map<string, number>,
  ): Promise<BoardCardPayload> {
    const assignee =
      row.assigneeKind && row.assigneeId
        ? (assignees.get(`${row.assigneeKind}:${row.assigneeId}`) ?? {
            kind: row.assigneeKind,
            id: row.assigneeId,
            name: row.assigneeId,
          })
        : null;
    return {
      id: row.id,
      code: `TUR-${row.seq}`,
      seq: row.seq,
      shared: row.shared,
      title: row.title,
      bodyMd: row.bodyMd,
      projectId: row.projectId,
      status: row.status,
      priority: row.priority,
      position: row.position,
      assignee,
      assigneeAgentId: row.assigneeAgentId,
      dueOn: row.dueOn,
      estimate: row.estimate,
      labels: row.labels,
      createdByKind: row.createdByKind,
      createdById: row.createdById,
      taskId: row.taskId,
      taskStatus: row.taskId
        ? (status.get(`${row.ownerUserId}:${row.taskId}`) ?? null)
        : null,
      commentCount: commentCounts.get(row.id) ?? 0,
      link: null,
      startedAt: row.startedAt?.toISOString() ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * Follow the linked task when it changes. Called by the card read and by the sweep: a task that
   * started, became ready, was resolved or reopened moves its card to the matching column.
   */
  async function syncRows(
    rows: readonly (typeof boardItems.$inferSelect)[],
  ): Promise<boolean> {
    const status = await taskStatuses(rows);
    let changed = false;
    for (const row of rows) {
      if (!row.taskId) continue;
      const target = statusForTask(
        status.get(`${row.ownerUserId}:${row.taskId}`) ?? null,
      );
      if (!target || target === row.status) continue;
      const previousStatus = row.status;
      const now = new Date();
      await database
        .update(boardItems)
        .set({ status: target as BoardStatus, updatedAt: now })
        .where(eq(boardItems.id, row.id));
      if (target === "in_review") {
        await recordEvent(database, {
          itemId: row.id,
          kind: "moved_to_review",
          actorKind: row.assigneeAgentId ? "agent" : "system",
          actorId: row.assigneeAgentId ?? null,
          fromStatus: previousStatus,
          toStatus: "in_review",
          createdAt: now,
        }).catch(() => {});
      }
      // The caller returns this very row: read it as the column now is, not as it was.
      (row as { status: BoardStatus }).status = target as BoardStatus;
      changed = true;
    }
    return changed;
  }

  return {
    /**
     * The Backlog, top to bottom. Position first, then the older card, so two cards that raced for
     * the same position still read in a stable order.
     */
    async list(
      owner: string,
      filter: BoardProjectFilter = "all",
    ): Promise<BoardItemPayload[]> {
      const where = projectMatches(filter);
      const rows = await database
        .select()
        .from(boardItems)
        .where(where ? and(inBacklog(owner), where) : inBacklog(owner))
        .orderBy(asc(boardItems.position), asc(boardItems.createdAt))
        .limit(500);
      return rows.map(record);
    },

    get: async (owner: string, id: string) =>
      record(await rowOf(owner, false, id)),

    /**
     * Every card the person may see, with the fields the new board draws. Filters are applied in
     * one query; the assignee and task status are resolved in batches, never per card.
     */
    async cards(
      actorId: string,
      company: boolean,
      filters: BoardFilters = {},
    ): Promise<BoardCardPayload[]> {
      const reach = visible(actorId, company);
      const conditions = [
        isNull(boardItems.archivedAt),
        ...(reach ? [reach] : []),
      ];
      if (filters.project && filters.project !== "all")
        conditions.push(
          filters.project === "none"
            ? isNull(boardItems.projectId)
            : eq(boardItems.projectId, filters.project),
        );
      if (filters.status && STATUSES.includes(filters.status as never))
        conditions.push(eq(boardItems.status, filters.status as never));
      if (filters.priority && PRIORITIES.includes(filters.priority as never))
        conditions.push(eq(boardItems.priority, filters.priority as never));
      if (filters.label)
        conditions.push(sql`${filters.label} = ANY(${boardItems.labels})`);
      if (filters.q) {
        const q = `%${filters.q.trim()}%`;
        conditions.push(
          or(ilike(boardItems.title, q), ilike(boardItems.bodyMd, q)) ??
            sql`true`,
        );
      }
      if (filters.assignee) {
        const [kind, id] = filters.assignee.includes(":")
          ? filters.assignee.split(":", 2)
          : [null, filters.assignee];
        if (kind === "agent" || kind === "person")
          conditions.push(
            and(
              eq(boardItems.assigneeKind, kind),
              eq(boardItems.assigneeId, id ?? ""),
            ) ?? sql`true`,
          );
        else conditions.push(eq(boardItems.assigneeId, id ?? ""));
      }
      const rows = await database
        .select()
        .from(boardItems)
        .where(and(...conditions))
        .orderBy(
          sql`case ${boardItems.status} when 'backlog' then 0 when 'todo' then 1 when 'in_progress' then 2 when 'in_review' then 3 else 4 end`,
          asc(boardItems.position),
          desc(boardItems.updatedAt),
        )
        .limit(500);
      if (rows.length === 0) return [];
      await syncRows(rows);
      const [assignees, status, commentCounts] = await Promise.all([
        assigneesById(rows),
        taskStatuses(rows),
        commentCountsByItem(rows.map((row) => row.id)),
      ]);
      return Promise.all(
        rows.map((row) => cardPayload(row, assignees, status, commentCounts)),
      );
    },

    /** One card by database id, in the scope the actor may see. */
    async card(
      actorId: string,
      company: boolean,
      id: string,
    ): Promise<BoardCardPayload> {
      const row = await rowOf(actorId, company, id);
      const [assignees, status, commentCounts] = await Promise.all([
        assigneesById([row]),
        taskStatuses([row]),
        commentCountsByItem([row.id]),
      ]);
      return cardPayload(row, assignees, status, commentCounts);
    },

    /** One card by the id a person reads (`TUR-17`), or null when it is not in reach. */
    async findByCode(
      actorId: string,
      company: boolean,
      code: string,
    ): Promise<BoardCardPayload | null> {
      const match = /^TUR-(\d+)$/i.exec(code.trim());
      if (!match) return null;
      const [row] = await database
        .select()
        .from(boardItems)
        .where(
          and(
            eq(boardItems.seq, Number(match[1])),
            isNull(boardItems.archivedAt),
            ...(visible(actorId, company) ? [visible(actorId, company)] : []),
          ),
        )
        .limit(1);
      if (!row) return null;
      const [assignees, status, commentCounts] = await Promise.all([
        assigneesById([row]),
        taskStatuses([row]),
        commentCountsByItem([row.id]),
      ]);
      return cardPayload(row, assignees, status, commentCounts);
    },

    async assignees(
      actorId: string,
      company: boolean,
    ): Promise<BoardAssignee[]> {
      const people = await database
        .select({ id: users.id, name: users.name, image: users.image })
        .from(users)
        .leftJoin(
          revokedAccess,
          sql`${revokedAccess.email} = lower(${users.email})`,
        )
        .where(
          company
            ? isNull(revokedAccess.email)
            : and(eq(users.id, actorId), isNull(revokedAccess.email)),
        )
        .orderBy(asc(users.name));
      const bots = await database
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .orderBy(asc(agents.name));
      return [
        ...bots.map((bot) => ({
          kind: "agent" as const,
          id: bot.id,
          name: bot.name,
          avatarSeed: bot.name,
        })),
        ...people.map((person) => ({
          kind: "person" as const,
          id: person.id,
          name: person.name ?? person.id,
          imageUrl: person.image,
          avatarSeed: person.name ?? person.id,
        })),
      ];
    },

    async labels(actorId: string, company: boolean): Promise<string[]> {
      const rows = await database
        .select({ labels: boardItems.labels })
        .from(boardItems)
        .where(
          and(
            isNull(boardItems.archivedAt),
            ...(visible(actorId, company) ? [visible(actorId, company)] : []),
          ),
        );
      const seen = new Map<string, string>();
      for (const row of rows)
        for (const label of row.labels) {
          const key = label.toLowerCase();
          if (!seen.has(key)) seen.set(key, label);
        }
      return [...seen.values()].sort((left, right) =>
        left.localeCompare(right),
      );
    },

    /**
     * A new card at the end of its column. The position and `TUR-n` are read in the insert, never
     * guessed: a second create can never land at the same place.
     */
    async create(input: NewBoardItem): Promise<BoardItemPayload> {
      const fields = checked({
        title: input.title,
        bodyMd: input.bodyMd ?? "",
        priority: input.priority ?? "media",
        status: input.status ?? "backlog",
        labels: input.labels ?? [],
        estimate: input.estimate ?? null,
        dueOn: input.dueOn ?? null,
        projectId: input.projectId ?? null,
      });
      const assignee = await assigneeFor(
        {
          kind: input.assigneeKind ?? (input.assigneeAgentId ? "agent" : null),
          id: input.assigneeId ?? input.assigneeAgentId ?? null,
        },
        fields.projectId ?? null,
        input.ownerUserId,
        input.company === true,
      );
      const at = new Date();
      const [row] = await database
        .insert(boardItems)
        .values({
          id: randomUUID(),
          ownerUserId: input.ownerUserId,
          title: fields.title ?? "",
          bodyMd: fields.bodyMd ?? "",
          priority: fields.priority ?? "media",
          status: fields.status ?? "backlog",
          position: sql`coalesce((select max(${boardItems.position}) + 1 from ${boardItems} where ${boardItems.status} = ${fields.status ?? "backlog"}), 1)`,
          assigneeAgentId: assignee?.kind === "agent" ? assignee.id : null,
          assigneeKind: assignee?.kind ?? null,
          assigneeId: assignee?.id ?? null,
          projectId: fields.projectId ?? null,
          dueOn: fields.dueOn ?? null,
          estimate: fields.estimate ?? null,
          labels: fields.labels ?? [],
          seq: nextSeq(),
          shared: input.company === true,
          createdByKind: input.createdByKind,
          createdById: input.createdById,
          createdAt: at,
          updatedAt: at,
        })
        .returning();
      if (!row) throw new BoardRefusedError("That item could not be saved.");
      await recordEvent(database, {
        itemId: row.id,
        kind: "created",
        actorKind: input.createdByKind,
        actorId: input.createdById,
        toStatus: row.status,
        createdAt: at,
      }).catch(() => {});
      const created = record(row);
      emitInternalAutomationEvent({
        id: `task_created_${row.id}`,
        type: "task.created",
        projectId: row.projectId ?? null,
        agentId: row.assigneeAgentId ?? null,
        toStatus: row.status,
        payload: {
          taskId: row.id,
          title: row.title,
          ownerUserId: row.ownerUserId,
        },
      });
      return created;
    },

    /** Change a card. A started card keeps its title and body: they are the task's conversation. */
    async update(
      actorId: string,
      company: boolean,
      id: string,
      fields: BoardItemFields,
    ): Promise<BoardItemPayload> {
      const found = await rowOf(actorId, company, id);
      if (
        found.taskId &&
        ((fields.title !== undefined && fields.title.trim() !== found.title) ||
          (fields.bodyMd !== undefined && fields.bodyMd !== found.bodyMd))
      )
        throw new BoardAlreadyStartedError();
      const checkedFields = checked({
        ...fields,
        title: found.taskId ? undefined : fields.title,
        bodyMd: found.taskId ? undefined : fields.bodyMd,
      });
      const projectId =
        checkedFields.projectId !== undefined
          ? checkedFields.projectId
          : found.projectId;
      const assignee =
        fields.assigneeKind !== undefined || fields.assigneeId !== undefined
          ? await assigneeFor(
              { kind: fields.assigneeKind, id: fields.assigneeId },
              projectId,
              actorId,
              company,
            )
          : fields.assigneeAgentId !== undefined
            ? await assigneeFor(
                {
                  kind: fields.assigneeAgentId ? "agent" : null,
                  id: fields.assigneeAgentId,
                },
                projectId,
                actorId,
                company,
              )
            : undefined;
      if (Object.keys(checkedFields).length === 0 && assignee === undefined)
        return record(found);
      /*
       * A status change is a move: it follows the task, refuses dragging work back and resolves the
       * task on Done. Doing it here keeps PATCH and POST /move on one rule.
       */
      if (checkedFields.status && checkedFields.status !== found.status) {
        await this.move(actorId, company, id, {
          status: checkedFields.status,
          assignee:
            assignee ??
            (found.assigneeKind && found.assigneeId
              ? { kind: found.assigneeKind, id: found.assigneeId }
              : null),
        });
        checkedFields.status = undefined;
      }
      const [row] = await database
        .update(boardItems)
        .set({
          ...checkedFields,
          ...(assignee !== undefined
            ? {
                assigneeKind: assignee?.kind ?? null,
                assigneeId: assignee?.id ?? null,
                assigneeAgentId:
                  assignee?.kind === "agent" ? assignee.id : null,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(boardItems.id, id),
            ...(visible(actorId, company) ? [visible(actorId, company)] : []),
          ),
        )
        .returning();
      if (!row) throw new BoardItemNotFoundError();
      return record(row);
    },

    /**
     * Move a card to a column, before/after a neighbour, and optionally to another assignee, in one
     * call. The column is renumbered so positions stay dense and two drags cannot collide.
     */
    async move(
      actorId: string,
      company: boolean,
      id: string,
      input: BoardMoveInput,
    ): Promise<BoardItemPayload> {
      if (!STATUSES.includes(input.status as never))
        throw new BoardRefusedError("That status does not exist.");
      const target = input.status as (typeof STATUSES)[number];
      const found = await rowOf(actorId, company, id);
      if (found.taskId) {
        const [task] = await tasks
          .list(found.ownerUserId)
          .then((rows) => rows.filter((row) => row.id === found.taskId));
        if (
          (target === "backlog" || target === "todo" || target === "done") &&
          (task?.status === "working" || task?.status === "needs_input")
        )
          throw new BoardWorkingError();
        if (target === "done" && task?.status !== "resolved")
          await tasks.resolve(found.ownerUserId, found.taskId);
        if (found.status === "done" && target !== "done")
          await tasks
            .reopen(found.ownerUserId, found.taskId)
            .catch(() => undefined);
      }
      const projectId = found.projectId;
      const assignee =
        input.assignee === undefined
          ? undefined
          : input.assignee === null
            ? null
            : await assigneeFor(
                { kind: input.assignee.kind, id: input.assignee.id },
                projectId,
                actorId,
                company,
              );
      await database.transaction(async (transaction) => {
        const siblings = await transaction
          .select({
            id: boardItems.id,
            position: boardItems.position,
            createdAt: boardItems.createdAt,
          })
          .from(boardItems)
          .where(
            and(
              eq(boardItems.status, target),
              isNull(boardItems.archivedAt),
              ...(visible(actorId, company) ? [visible(actorId, company)] : []),
            ),
          )
          .for("update");
        const ordered = siblings
          .filter((row) => row.id !== id)
          .sort(
            (left, right) =>
              left.position - right.position ||
              left.createdAt.getTime() - right.createdAt.getTime(),
          );
        let index = ordered.length;
        if (input.beforeId) {
          const at = ordered.findIndex((row) => row.id === input.beforeId);
          if (at >= 0) index = at;
        } else if (input.afterId) {
          const at = ordered.findIndex((row) => row.id === input.afterId);
          if (at >= 0) index = at + 1;
        }
        ordered.splice(index, 0, {
          id,
          position: 0,
          createdAt: new Date(),
        });
        await transaction
          .update(boardItems)
          .set({
            status: target,
            position: ordered.length,
            updatedAt: new Date(),
            ...(assignee !== undefined
              ? {
                  assigneeKind: assignee?.kind ?? null,
                  assigneeId: assignee?.id ?? null,
                  assigneeAgentId:
                    assignee?.kind === "agent" ? assignee.id : null,
                }
              : {}),
          })
          .where(eq(boardItems.id, id));
        for (const [position, row] of ordered.entries())
          await transaction
            .update(boardItems)
            .set({ position })
            .where(eq(boardItems.id, row.id));
        if (found.status !== target) {
          await recordEvent(transaction, {
            itemId: id,
            kind: target === "in_review" ? "moved_to_review" : "moved",
            actorKind: "person",
            actorId,
            fromStatus: found.status,
            toStatus: target,
          });
        }
      });
      const moved = record(await rowOf(actorId, company, id));
      statusChanged(found, target);
      return moved;
    },

    /** The sweep's half of the task sync: every started card, grouped by owner. */
    async sync(actorId: string, company: boolean): Promise<number> {
      const rows = await database
        .select()
        .from(boardItems)
        .where(
          and(
            isNull(boardItems.archivedAt),
            sql`${boardItems.taskId} IS NOT NULL`,
            ...(visible(actorId, company) ? [visible(actorId, company)] : []),
          ),
        )
        .limit(500);
      const status = await taskStatuses(rows);
      let changed = 0;
      for (const row of rows) {
        const target = statusForTask(
          row.taskId
            ? (status.get(`${row.ownerUserId}:${row.taskId}`) ?? null)
            : null,
        );
        if (!target || target === row.status) continue;
        const now = new Date();
        const updated = await database
          .update(boardItems)
          .set({ status: target as BoardStatus, updatedAt: now })
          .where(
            and(eq(boardItems.id, row.id), eq(boardItems.status, row.status)),
          )
          .returning({ id: boardItems.id });
        if (updated.length > 0 && target === "in_review") {
          await recordEvent(database, {
            itemId: row.id,
            kind: "moved_to_review",
            actorKind: row.assigneeAgentId ? "agent" : "system",
            actorId: row.assigneeAgentId ?? null,
            fromStatus: row.status,
            toStatus: "in_review",
            createdAt: now,
          }).catch(() => {});
          statusChanged(row, "in_review");
        }
        changed += 1;
      }
      return changed;
    },

    /** The background sweep: every owner with a started card, one read each. */
    async syncAll(): Promise<number> {
      const owners = await database
        .selectDistinct({ owner: boardItems.ownerUserId })
        .from(boardItems)
        .where(sql`${boardItems.taskId} IS NOT NULL`);
      let changed = 0;
      for (const owner of owners)
        changed += await this.sync(owner.owner, false);
      return changed;
    },

    /** Archive in the board the actor may edit (Company) or only their own (Solo). */
    async archiveCard(
      actorId: string,
      company: boolean,
      id: string,
    ): Promise<BoardCardPayload> {
      const found = await rowOf(actorId, company, id);
      if (found.archivedAt) return this.card(actorId, company, id);
      await database
        .update(boardItems)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(boardItems.id, id),
            ...(visible(actorId, company) ? [visible(actorId, company)] : []),
          ),
        );
      taskDeleted(found);
      return this.card(actorId, company, id);
    },

    async archive(owner: string, id: string): Promise<BoardItemPayload> {
      const found = await rowOf(owner, false, id);
      if (found.archivedAt) return record(found);
      const [row] = await database
        .update(boardItems)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(boardItems.ownerUserId, owner), eq(boardItems.id, id)))
        .returning();
      if (!row) throw new BoardItemNotFoundError();
      taskDeleted(found);
      return record(row);
    },

    /**
     * Gone for good, which is the person's alone. A card that already started is refused rather than
     * unlinked: its task and conversation stay, and a card deleted here would leave the board with
     * work nobody can trace back to what asked for it.
     */
    async remove(owner: string, id: string): Promise<void> {
      const found = await rowOf(owner, false, id);
      if (found.taskId)
        throw new BoardRefusedError(
          "That item has already started, so it can be archived but not deleted.",
        );
      const removed = await database
        .delete(boardItems)
        .where(
          and(
            eq(boardItems.ownerUserId, owner),
            eq(boardItems.id, id),
            isNull(boardItems.taskId),
          ),
        )
        .returning({ id: boardItems.id });
      if (removed.length === 0) throw new BoardItemNotFoundError();
      taskDeleted(found);
    },

    /**
     * The person's tasks, with the project of each task's conversation, filtered the way the board
     * filters. The task's status is the store's, not a copy.
     */
    async tasks(
      owner: string,
      filter: BoardProjectFilter = "all",
    ): Promise<BoardTask[]> {
      const listed = await tasks.list(owner);
      if (listed.length === 0) return [];
      const projectOf = new Map(
        (
          await database
            .select({
              id: channels.id,
              projectId: channels.projectId,
            })
            .from(channels)
            .where(
              inArray(
                channels.id,
                listed.map((task) => task.channelId),
              ),
            )
        ).map((row) => [row.id, row.projectId]),
      );
      return listed
        .map((task) => ({
          ...task,
          projectId: projectOf.get(task.channelId) ?? null,
        }))
        .filter(
          (task) =>
            filter === "all" ||
            (filter === "none"
              ? task.projectId === null
              : task.projectId === filter),
        );
    },

    // ---- Tasks Stage 2 (#703): activity, comments, approve, request-changes, subtasks, deliveries

    /**
     * Records the agent's reply (with delivered attachments) and transitions the card into
     * `in_review` at the end of a task's turn (wired from `tasks/turn.ts`).
     */
    async recordAgentTurn(
      ownerUserId: string,
      channelId: string,
      agentId: string,
      replyText: string,
    ): Promise<void> {
      const [linked] = await database
        .select({ item: boardItems })
        .from(boardItems)
        .innerJoin(botTasks, eq(botTasks.id, boardItems.taskId))
        .where(
          and(
            eq(botTasks.channelId, channelId),
            eq(boardItems.ownerUserId, ownerUserId),
            isNull(boardItems.archivedAt),
          ),
        )
        .limit(1);
      if (!linked) return;
      const { item } = linked;
      // Each reply carries the files it delivered, not those of the turns before it again.
      const [previous] = await database
        .select({ at: sql<Date | null>`max(${boardItemEvents.createdAt})` })
        .from(boardItemEvents)
        .where(
          and(
            eq(boardItemEvents.itemId, item.id),
            eq(boardItemEvents.kind, "agent_comment"),
          ),
        );
      const since = previous?.at ? new Date(previous.at) : null;
      const delivered = await database
        .select({
          id: attachments.id,
          name: attachments.name,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
        })
        .from(attachments)
        .where(
          and(
            eq(attachments.channelId, channelId),
            isNotNull(attachments.deliveredAgentId),
            isNotNull(attachments.attachedAt),
            since ? gt(attachments.attachedAt, since) : undefined,
          ),
        )
        .orderBy(desc(attachments.attachedAt), desc(attachments.id))
        .limit(20);
      const eventAttachments = delivered.map((file) =>
        toEventAttachment({
          id: file.id,
          channelId,
          name: file.name,
          mimeType: file.mimeType,
          kind: kindOfStored(file.name, file.mimeType),
          sizeBytes: file.sizeBytes,
        }),
      );
      const trimmed = replyText.trim();
      const now = new Date();
      if (trimmed || eventAttachments.length > 0) {
        await recordEvent(database, {
          itemId: item.id,
          kind: "agent_comment",
          actorKind: "agent",
          actorId: agentId,
          bodyMd: trimmed || null,
          attachments: eventAttachments,
          createdAt: now,
        });
      }
      if (item.status !== "in_review" && item.status !== "done") {
        const reviewAt = new Date(now.getTime() + 1);
        // The sweep may have moved it a moment ago: whoever moves it writes the line, once.
        const updated = await database
          .update(boardItems)
          .set({ status: "in_review", updatedAt: reviewAt })
          .where(
            and(eq(boardItems.id, item.id), eq(boardItems.status, item.status)),
          )
          .returning({ id: boardItems.id });
        if (updated.length === 0) return;
        await recordEvent(database, {
          itemId: item.id,
          kind: "moved_to_review",
          actorKind: "agent",
          actorId: agentId,
          fromStatus: item.status,
          toStatus: "in_review",
          createdAt: reviewAt,
        });
        statusChanged(item, "in_review");
      }
    },

    /**
     * Records a safe, classified failure line on the linked board card when a task turn fails on
     * its final attempt. Never stores raw provider errors or internal paths.
     */
    async recordAgentFailure(
      ownerUserId: string,
      channelId: string,
      agentId: string,
      reason: BoardFailureReason,
    ): Promise<void> {
      const [linked] = await database
        .select({ item: boardItems })
        .from(boardItems)
        .innerJoin(botTasks, eq(botTasks.id, boardItems.taskId))
        .where(
          and(
            eq(botTasks.channelId, channelId),
            eq(boardItems.ownerUserId, ownerUserId),
            isNull(boardItems.archivedAt),
          ),
        )
        .limit(1);
      if (!linked) return;
      const copy = boardFailureMessage(reason);
      await recordEvent(database, {
        itemId: linked.item.id,
        kind: "agent_comment",
        actorKind: "agent",
        actorId: agentId,
        bodyMd: copy["pt-BR"],
        failureReason: reason,
      });
    },

    async uploadAttachment(
      actorId: string,
      company: boolean,
      id: string,
      file: { name: string; declaredType: string; bytes: Uint8Array },
    ): Promise<
      | { ok: true; attachment: BoardEventAttachment }
      | { ok: false; status: 409 | 413 | 415 | 503; error: string }
    > {
      await rowOf(actorId, company, id);
      const validated = validateBoardAttachmentBytes({
        name: file.name,
        declaredType: file.declaredType,
        bytes: file.bytes,
        objectStore: Boolean(stage2.blobStore),
      });
      if (!validated.ok) return validated;

      // A file nobody sent within a day frees its slot; its object goes through the deletion queue.
      await database
        .delete(boardItemAttachments)
        .where(
          and(
            eq(boardItemAttachments.itemId, id),
            eq(boardItemAttachments.uploadedBy, actorId),
            isNull(boardItemAttachments.attachedAt),
            lt(
              boardItemAttachments.createdAt,
              new Date(Date.now() - STAGED_ATTACHMENT_MS),
            ),
          ),
        );
      const [staged] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(boardItemAttachments)
        .where(
          and(
            eq(boardItemAttachments.itemId, id),
            eq(boardItemAttachments.uploadedBy, actorId),
            isNull(boardItemAttachments.attachedAt),
          ),
        );
      const waiting = staged?.count ?? 0;
      if (waiting >= MAX_ATTACHMENTS_PER_MESSAGE) {
        return {
          ok: false,
          status: 409,
          error: `You can attach ${MAX_ATTACHMENTS_PER_MESSAGE} files to a comment, and ${waiting} are already waiting to send.`,
        };
      }

      const attachmentId = newAttachmentId();
      const objectKey = stage2.blobStore
        ? attachmentObjectKey(attachmentId)
        : null;
      if (stage2.blobStore && objectKey) {
        try {
          await putAttachmentObject(
            stage2.blobStore,
            attachmentId,
            file.bytes,
            validated.mimeType,
          );
        } catch (error) {
          console.error(
            `Could not store a board attachment for ${actorId} on ${id}.`,
            error,
          );
          return {
            ok: false,
            status: 503,
            error: "Couldn't upload that file. Try again.",
          };
        }
      }

      try {
        const [inserted] = await database
          .insert(boardItemAttachments)
          .values({
            id: attachmentId,
            itemId: id,
            uploadedBy: actorId,
            name: validated.name,
            mimeType: validated.mimeType,
            sizeBytes: validated.sizeBytes,
            bytes: stage2.blobStore ? null : Buffer.from(file.bytes),
            storage: stage2.blobStore ? "s3" : "postgres",
            storageKey: objectKey,
            sha256: validated.sha256,
            kind: validated.libraryKind,
          })
          .returning();
        if (!inserted) {
          await deleteAttachmentObject(stage2.blobStore, objectKey);
          return {
            ok: false,
            status: 503,
            error: "Couldn't upload that file. Try again.",
          };
        }
        return {
          ok: true,
          attachment: toBoardCommentAttachment({
            id: inserted.id,
            itemId: id,
            name: inserted.name,
            mimeType: inserted.mimeType,
            kind: inserted.kind,
            sizeBytes: inserted.sizeBytes,
          }),
        };
      } catch (error) {
        await deleteAttachmentObject(stage2.blobStore, objectKey);
        console.error(
          `Could not persist a board attachment for ${actorId} on ${id}.`,
          error,
        );
        return {
          ok: false,
          status: 503,
          error: "Couldn't upload that file. Try again.",
        };
      }
    },

    async readAttachment(
      actorId: string,
      company: boolean,
      id: string,
      attachmentId: string,
    ): Promise<
      | {
          ok: true;
          body: NonNullable<Awaited<ReturnType<typeof openAttachmentBody>>>;
          headers: Record<string, string>;
        }
      | { ok: false; status: 404 | 503; error: string }
    > {
      await rowOf(actorId, company, id);
      if (!isBoardAttachmentUuid(attachmentId)) {
        return { ok: false, status: 404, error: "No such attachment." };
      }
      const [row] = await database
        .select({
          name: boardItemAttachments.name,
          mimeType: boardItemAttachments.mimeType,
          sizeBytes: boardItemAttachments.sizeBytes,
          bytes: boardItemAttachments.bytes,
          storage: boardItemAttachments.storage,
          storageKey: boardItemAttachments.storageKey,
        })
        .from(boardItemAttachments)
        .where(
          and(
            eq(boardItemAttachments.id, attachmentId),
            eq(boardItemAttachments.itemId, id),
            or(
              isNotNull(boardItemAttachments.attachedAt),
              eq(boardItemAttachments.uploadedBy, actorId),
            ),
          ),
        )
        .limit(1);
      if (!row) {
        return { ok: false, status: 404, error: "No such attachment." };
      }
      const body = await openAttachmentBody(stage2.blobStore, {
        storage: row.storage === "s3" ? "s3" : "postgres",
        storageKey: row.storageKey,
        bytes: row.bytes,
        sizeBytes: row.sizeBytes,
      }).catch(() => null);
      if (!body) {
        return {
          ok: false,
          status: 503,
          error: "Couldn't open that attachment. Try again.",
        };
      }
      return {
        ok: true,
        body,
        headers: boardAttachmentHeaders(row),
      };
    },

    async listActivity(
      actorId: string,
      company: boolean,
      id: string,
      options: { cursor?: string | null; limit?: string | number | null } = {},
    ): Promise<BoardItemActivityPage> {
      const found = await rowOf(actorId, company, id);
      const mine = found.ownerUserId === actorId;
      const limit = clampActivityLimit(options.limit);
      const cursor = decodeActivityCursor(options.cursor);
      const conditions = [eq(boardItemEvents.itemId, id)];
      // What the agent wrote and delivered is its conversation with the owner, which a colleague who
      // sees a shared card can't open. They see the card move, not what was said in there.
      if (!mine)
        conditions.push(
          notInArray(boardItemEvents.kind, [
            "agent_comment",
            "changes_requested",
          ]),
        );
      if (cursor) {
        conditions.push(
          sql`(${boardItemEvents.createdAt}, ${boardItemEvents.id}) > (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id})`,
        );
      }
      const rows = await database
        .select()
        .from(boardItemEvents)
        .where(and(...conditions))
        .orderBy(asc(boardItemEvents.createdAt), asc(boardItemEvents.id))
        .limit(limit + 1);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const last = pageRows[pageRows.length - 1];
      return {
        events: await eventPayloads(pageRows),
        nextCursor:
          hasMore && last
            ? encodeActivityCursor(last.createdAt, last.id)
            : null,
        hasMore,
        canAskAgent: mine && found.taskId !== null,
      };
    },

    async addComment(
      actorId: string,
      company: boolean,
      id: string,
      rawText: unknown,
      rawAttachmentIds?: unknown,
    ): Promise<{ event: BoardItemEvent; card: BoardCardPayload }> {
      await rowOf(actorId, company, id);
      let hasAttachments = false;
      try {
        hasAttachments = parseAttachmentIds(rawAttachmentIds).length > 0;
      } catch (error) {
        throw new BoardRefusedError(
          error instanceof Error ? error.message : "Invalid attachments.",
        );
      }
      const bodyMd =
        hasAttachments &&
        (rawText === undefined ||
          rawText === null ||
          (typeof rawText === "string" && rawText.trim() === ""))
          ? null
          : validateCommentText(rawText);
      const now = new Date();
      const inserted = await database.transaction(async (transaction) => {
        const claimed = await claimCommentAttachments(
          transaction,
          actorId,
          id,
          rawAttachmentIds,
          now,
        );
        const eventAttachments = claimed.map((row) =>
          toBoardCommentAttachment({
            id: row.id,
            itemId: id,
            name: row.name,
            mimeType: row.mimeType,
            kind: row.kind,
            sizeBytes: row.sizeBytes,
          }),
        );
        return recordEvent(transaction, {
          itemId: id,
          kind: "person_comment",
          actorKind: "person",
          actorId,
          bodyMd,
          attachments: eventAttachments,
          createdAt: now,
        });
      });
      const [event] = await eventPayloads([inserted]);
      return {
        event: event as BoardItemEvent,
        card: await this.card(actorId, company, id),
      };
    },

    async approve(
      actorId: string,
      company: boolean,
      id: string,
    ): Promise<ApproveBoardItemResponse<BoardCardPayload>> {
      const found = await rowOf(actorId, company, id);
      const taskStatus = found.taskId
        ? ((await taskStatuses([found])).get(
            `${found.ownerUserId}:${found.taskId}`,
          ) ?? null)
        : null;
      const decision = decideApprove({ status: found.status, taskStatus });
      if (decision.kind === "noop_already_done") {
        return {
          card: await this.card(actorId, company, id),
          approved: true,
          alreadyApproved: true,
          event: null,
        };
      }
      if (found.taskId && taskStatus !== "resolved") {
        try {
          await tasks.resolve(found.ownerUserId, found.taskId);
        } catch (error) {
          if (error instanceof TaskResolveConflict)
            throw new BoardWorkingError();
          throw error;
        }
      }
      const now = new Date();
      const inserted = await database.transaction(async (transaction) => {
        await transaction
          .update(boardItems)
          .set({ status: "done", updatedAt: now })
          .where(eq(boardItems.id, id));
        return recordEvent(transaction, {
          itemId: id,
          kind: "approved",
          actorKind: "person",
          actorId,
          fromStatus: decision.fromStatus,
          toStatus: decision.toStatus,
          createdAt: now,
        });
      });
      statusChanged(found, decision.toStatus);
      const [event] = await eventPayloads([inserted]);
      return {
        card: await this.card(actorId, company, id),
        approved: true,
        alreadyApproved: false,
        event: event as BoardItemEvent,
      };
    },

    async requestChanges(
      actorId: string,
      company: boolean,
      id: string,
      rawText: unknown,
      rawAttachmentIds?: unknown,
    ): Promise<RequestBoardChangesResponse<BoardCardPayload>> {
      const found = await rowOf(actorId, company, id);
      // The agent answers in the owner's conversation and with the owner's apps, so only they may
      // put it to work, as with Start. A colleague who sees the card leaves a comment.
      if (found.ownerUserId !== actorId) throw new BoardNotOwnerError();
      const taskStatus = found.taskId
        ? ((await taskStatuses([found])).get(
            `${found.ownerUserId}:${found.taskId}`,
          ) ?? null)
        : null;
      const decision = decideRequestChanges({
        status: found.status,
        taskId: found.taskId,
        taskStatus,
        text: rawText,
      });
      if (decision.reopenTask) {
        await tasks.reopen(found.ownerUserId, decision.taskId);
      }
      const now = new Date();
      const { inserted, turnAttachments } = await database.transaction(
        async (transaction) => {
          const claimed = await claimCommentAttachments(
            transaction,
            actorId,
            id,
            rawAttachmentIds,
            now,
          );
          const eventAttachments = claimed.map((row) =>
            toBoardCommentAttachment({
              id: row.id,
              itemId: id,
              name: row.name,
              mimeType: row.mimeType,
              kind: row.kind,
              sizeBytes: row.sizeBytes,
            }),
          );
          const bridged: TaskTurnAttachment[] = [];
          if (claimed.length > 0) {
            const [taskRow] = await transaction
              .select({ channelId: botTasks.channelId })
              .from(botTasks)
              .where(eq(botTasks.id, decision.taskId))
              .limit(1);
            if (taskRow) {
              for (const row of claimed) {
                const channelAttachmentId = newAttachmentId();
                const home = await channelCopyOf(row, channelAttachmentId);
                await transaction.insert(attachments).values({
                  id: channelAttachmentId,
                  channelId: taskRow.channelId,
                  uploadedBy: found.ownerUserId,
                  uploadGroup: "board-comment",
                  name: row.name,
                  mimeType: row.mimeType,
                  sizeBytes: row.sizeBytes,
                  ...home,
                  sha256: row.sha256,
                  kind: row.kind,
                  attachedAt: now,
                });
                bridged.push({
                  id: channelAttachmentId,
                  name: row.name,
                  mimeType: row.mimeType,
                });
              }
            }
          }
          await transaction
            .update(boardItems)
            .set({ status: "in_progress", updatedAt: now })
            .where(eq(boardItems.id, id));
          const eventRow = await recordEvent(transaction, {
            itemId: id,
            kind: "changes_requested",
            actorKind: "person",
            actorId,
            bodyMd: decision.text,
            fromStatus: decision.fromStatus,
            toStatus: decision.toStatus,
            attachments: eventAttachments,
            createdAt: now,
          });
          return { inserted: eventRow, turnAttachments: bridged };
        },
      );
      statusChanged(found, decision.toStatus);
      const queued = stage2.queueFollowUp
        ? await stage2.queueFollowUp(
            found.ownerUserId,
            decision.taskId,
            inserted.id,
            decision.text,
            turnAttachments.length > 0 ? turnAttachments : undefined,
          )
        : false;
      const [event] = await eventPayloads([inserted]);
      return {
        card: await this.card(actorId, company, id),
        event: event as BoardItemEvent,
        taskId: decision.taskId,
        queued,
      };
    },

    async listSubtasks(
      actorId: string,
      company: boolean,
      id: string,
    ): Promise<BoardSubtasksResponse> {
      const found = await rowOf(actorId, company, id);
      if (!found.taskId || found.ownerUserId !== actorId) {
        return { subtasks: [], counts: todoCounts([]), taskId: null };
      }
      if (!stage2.readThreadMessages) {
        return { subtasks: [], counts: todoCounts([]), taskId: found.taskId };
      }
      const [mapping] = await database
        .select({ threadId: intelligenceChannelMappings.threadId })
        .from(botTasks)
        .innerJoin(
          intelligenceChannelMappings,
          and(
            eq(intelligenceChannelMappings.channelId, botTasks.channelId),
            eq(intelligenceChannelMappings.userId, botTasks.ownerUserId),
          ),
        )
        .where(
          and(
            eq(botTasks.id, found.taskId),
            eq(botTasks.ownerUserId, found.ownerUserId),
          ),
        )
        .limit(1);
      if (!mapping?.threadId) {
        return { subtasks: [], counts: todoCounts([]), taskId: found.taskId };
      }
      const history = await stage2
        .readThreadMessages({
          threadId: mapping.threadId,
          userId: found.ownerUserId,
        })
        .catch(() => ({ messages: [] as unknown[] }));
      const extracted = extractSubtasksFromMessages(history.messages);
      return {
        subtasks: extracted.subtasks,
        counts: extracted.counts,
        taskId: found.taskId,
      };
    },

    async listDeliveries(
      actorId: string,
      company: boolean,
      id: string,
    ): Promise<BoardDeliveriesResponse> {
      const found = await rowOf(actorId, company, id);
      if (!found.taskId || found.ownerUserId !== actorId) {
        return {
          deliveries: [],
          taskId: null,
          channelId: null,
          truncated: false,
        };
      }
      const [task] = await database
        .select({ channelId: botTasks.channelId })
        .from(botTasks)
        .where(
          and(
            eq(botTasks.id, found.taskId),
            eq(botTasks.ownerUserId, found.ownerUserId),
          ),
        )
        .limit(1);
      if (!task?.channelId) {
        return {
          deliveries: [],
          taskId: found.taskId,
          channelId: null,
          truncated: false,
        };
      }
      const rows = await database
        .select({
          id: attachments.id,
          name: attachments.name,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
          attachedAt: attachments.attachedAt,
          deliveredAgentId: attachments.deliveredAgentId,
          agentName: agents.name,
        })
        .from(attachments)
        .leftJoin(agents, eq(agents.id, attachments.deliveredAgentId))
        .where(
          and(
            eq(attachments.channelId, task.channelId),
            isNotNull(attachments.deliveredAgentId),
            isNotNull(attachments.attachedAt),
          ),
        )
        .orderBy(desc(attachments.attachedAt), desc(attachments.id))
        .limit(MAX_DELIVERIES + 1);
      const truncated = rows.length > MAX_DELIVERIES;
      const page = truncated ? rows.slice(0, MAX_DELIVERIES) : rows;
      return {
        deliveries: page.map((row) =>
          buildDeliveryItem({
            id: row.id,
            channelId: task.channelId,
            name: row.name,
            mimeType: row.mimeType,
            kind: kindOfStored(row.name, row.mimeType),
            sizeBytes: row.sizeBytes,
            deliveredAt: row.attachedAt as Date,
            agentId: row.deliveredAgentId,
            agentName: row.agentName,
          }),
        ),
        taskId: found.taskId,
        channelId: task.channelId,
        truncated,
      };
    },
  };
}
