import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import type { ChannelStore } from "../channels/routes";
import type { Database } from "../db/client";
import {
  boardItemEvents,
  boardItems,
  projectAgents,
  projects,
} from "../db/schema";
import type { BoardStore } from "./store";
import {
  BoardItemNotFoundError,
  BoardRefusedError,
  BoardScopeError,
} from "./types";

export type BoardStart = ReturnType<typeof createBoardStart>;

/** What the task runner offers the board: queue a task's first turn, once per task. */
export type BoardTurnQueue = (
  ownerUserId: string,
  taskId: string,
  text: string,
) => Promise<void>;

/**
 * Starting a card: it becomes a task in a conversation of its own, filed under the card's project,
 * and the card stops being a Backlog card.
 *
 * ONE TRANSACTION FOR THE THREE WRITES, so a card can never point at a task that does not exist and
 * a started task can never have no card. The turn is queued after the commit: a queue that is down
 * leaves the task and the card correct, and the task sweep picks the turn up later.
 *
 * WHO MAY DO IT. Only the card's owner. The Bot named on the card must be one this person can see
 * and, when the card has a project, one in that project: a card filed in a project is for that
 * project's team, and starting it with an outsider would put the work in a conversation the project
 * never had.
 */
export function createBoardStart(deps: {
  database: Database;
  board: Pick<BoardStore, "get" | "tasks">;
  channels: Pick<ChannelStore, "create">;
  /** The task row, on the card's own transaction. */
  tasks: Pick<import("../tasks/store").TaskStore, "create">;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  queueTurn: BoardTurnQueue;
  /** Whether the person may use that Bot, the same rule every other run applies. */
  agentVisible: (ownerUserId: string, agentId: string) => Promise<boolean>;
}) {
  return {
    async start(ownerUserId: string, id: string) {
      const item = await deps.board.get(ownerUserId, id);
      if (item.taskId)
        throw new BoardRefusedError("That item has already been started.");
      const agentId = item.assigneeAgentId;
      if (!agentId)
        throw new BoardRefusedError("Choose an agent before starting.");
      if (!(await deps.agentVisible(ownerUserId, agentId)))
        throw new BoardScopeError("That agent is not available to you.");
      if (item.projectId) {
        const [member] = await deps.database
          .select({ agentId: projectAgents.agentId })
          .from(projectAgents)
          .where(
            and(
              eq(projectAgents.projectId, item.projectId),
              eq(projectAgents.agentId, agentId),
            ),
          )
          .limit(1);
        if (!member)
          throw new BoardScopeError("That agent is not in the item's project.");
        const [project] = await deps.database
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, item.projectId))
          .limit(1);
        if (!project) throw new BoardItemNotFoundError();
      }
      const actor = await deps.actorFor(ownerUserId);
      const task = await deps.database.transaction(async (transaction) => {
        const [before] = await transaction
          .select({ status: boardItems.status })
          .from(boardItems)
          .where(
            and(
              eq(boardItems.id, id),
              eq(boardItems.ownerUserId, ownerUserId),
              isNull(boardItems.taskId),
            ),
          )
          .limit(1);
        const channel = await deps.channels.create(
          actor,
          [agentId],
          transaction,
          item.projectId,
        );
        const created = await deps.tasks.create(
          {
            ownerUserId,
            agentId,
            channelId: channel.id,
            title: item.title,
            why: item.bodyMd.trim() || null,
            origin: "board",
            suggestionId: null,
            sourceApp: null,
            sourceLink: null,
          },
          transaction,
        );
        if (!created)
          throw new BoardRefusedError("That item could not be started.");
        /*
         * The card's own row decides the race. Two starts at once each make a conversation and a
         * task; only one can still find `task_id` empty here, and the one that cannot throws, which
         * rolls its conversation and its task back with it. Without this the second start would
         * leave a task nobody can reach from the board.
         */
        const now = new Date();
        const [linked] = await transaction
          .update(boardItems)
          .set({
            taskId: created.id,
            startedAt: now,
            status: "in_progress",
            assigneeKind: "agent",
            assigneeId: agentId,
            assigneeAgentId: agentId,
            updatedAt: now,
          })
          .where(
            and(
              eq(boardItems.id, id),
              eq(boardItems.ownerUserId, ownerUserId),
              isNull(boardItems.taskId),
            ),
          )
          .returning({ id: boardItems.id });
        if (!linked)
          throw new BoardRefusedError("That item has already been started.");
        await transaction.insert(boardItemEvents).values({
          id: randomUUID(),
          itemId: id,
          kind: "agent_started",
          actorKind: "agent",
          actorId: agentId,
          bodyMd: null,
          fromStatus: before?.status ?? "backlog",
          toStatus: "in_progress",
          attachments: [],
          createdAt: now,
        });
        return created;
      });
      /*
       * The ask is the card as written: its title, then its body. The task's conversation opens on
       * that as the person's own message, which is what the Bot reads before doing anything.
       */
      const text = item.bodyMd.trim()
        ? `${item.title}\n\n${item.bodyMd.trim()}`
        : item.title;
      await deps.queueTurn(ownerUserId, task.id, text);
      return {
        item: await deps.board.get(ownerUserId, id),
        taskId: task.id,
        channelId: task.channelId,
      };
    },
  };
}
