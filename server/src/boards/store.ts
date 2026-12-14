/**
 * Persistence store for Collaborative Boards (#789).
 *
 * Mirrors `server/src/pages/store.ts`:
 * - Every board belongs to a project; non-members receive 404 (`BoardNotFoundError`).
 * - Append-only versioning in `board_versions` with optimistic concurrency (`expectedVersion`).
 * - Sanitized declarative JSON documents (no HTML, live nodes store `ref` only).
 * - Q3: threaded comments (`parentId`, `resolvedAt`, `commentCountsByNode`, atomic `@agent` claim).
 * - Q4: `lastEditedBy` and `lastEditedAt` on board GET and project board lists.
 */

import { randomUUID } from "node:crypto";
import {
  type BoardAuthorKind,
  type BoardCommentRecord,
  type BoardCommentStatus,
  type BoardDetail,
  type BoardSummary,
  type BoardVersionRecord,
  emptyBoardDocument,
} from "@openbot/shared/boards";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  boardComments,
  boards,
  boardVersions,
  projectAgents,
  projectMembers,
  projects,
} from "../db/schema";
import { countCommentsByNode } from "./ask-and-flow";
import {
  BoardNotFoundError,
  BoardPermissionError,
  BoardVersionConflictError,
} from "./errors";
import { sanitizeBoardDocument, sanitizeBoardTitle } from "./sanitize";

export type BoardActor = {
  id: string;
  role: "admin" | "user";
};

export type CreateBoardInput = {
  projectId: string;
  title: string;
  document?: unknown;
  createdByKind: BoardAuthorKind;
  createdById: string;
  reason?: string;
  actor?: BoardActor;
  agentId?: string;
};

export type UpdateBoardDocumentInput = {
  boardId: string;
  expectedVersion: number;
  document: unknown;
  title?: string;
  authorKind: BoardAuthorKind;
  authorId: string;
  reason?: string;
  actor?: BoardActor;
  agentId?: string;
};

export type BoardStore = ReturnType<typeof createBoardStore>;

export function createBoardStore(database: Database) {
  async function assertProjectAccessForActor(
    actor: BoardActor,
    projectId: string,
  ): Promise<void> {
    const [project] = await database
      .select({ id: projects.id, ownerUserId: projects.ownerUserId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new BoardNotFoundError();
    if (actor.role === "admin" || project.ownerUserId === actor.id) return;
    const [member] = await database
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, actor.id),
        ),
      )
      .limit(1);
    if (!member) throw new BoardNotFoundError();
  }

  async function assertProjectAccessForAgent(
    agentId: string,
    projectId: string,
  ): Promise<void> {
    const [project] = await database
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new BoardNotFoundError();
    const [membership] = await database
      .select({ agentId: projectAgents.agentId })
      .from(projectAgents)
      .where(
        and(
          eq(projectAgents.projectId, projectId),
          eq(projectAgents.agentId, agentId),
        ),
      )
      .limit(1);
    if (!membership) {
      throw new BoardPermissionError(
        "Este agente não pertence ao projeto do quadro.",
      );
    }
  }

  function toSummary(
    row: typeof boards.$inferSelect,
    nodeCount: number,
  ): BoardSummary {
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      currentVersion: row.currentVersion,
      createdByKind: row.createdByKind,
      createdById: row.createdById,
      nodeCount,
      lastEditedBy: {
        kind: row.lastEditedByKind ?? row.createdByKind,
        id: row.lastEditedById || row.createdById,
      },
      lastEditedAt: (row.lastEditedAt ?? row.updatedAt).toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    };
  }

  function toVersion(
    row: typeof boardVersions.$inferSelect,
  ): BoardVersionRecord {
    return {
      id: row.id,
      boardId: row.boardId,
      version: row.version,
      document: row.document,
      authorKind: row.authorKind,
      authorId: row.authorId,
      reason: row.reason ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  function toComment(
    row: typeof boardComments.$inferSelect,
  ): BoardCommentRecord {
    return {
      id: row.id,
      boardId: row.boardId,
      nodeId: row.nodeId,
      authorId: row.authorId,
      authorKind: row.authorKind ?? "person",
      parentId: row.parentId ?? null,
      resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
      text: row.text,
      status: row.status,
      appliedVersion: row.appliedVersion ?? null,
      error: row.error ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function loadBoardDetail(
    row: typeof boards.$inferSelect,
  ): Promise<BoardDetail> {
    const [latest] = await database
      .select()
      .from(boardVersions)
      .where(
        and(
          eq(boardVersions.boardId, row.id),
          eq(boardVersions.version, row.currentVersion),
        ),
      )
      .limit(1);
    const comments = await database
      .select()
      .from(boardComments)
      .where(eq(boardComments.boardId, row.id))
      .orderBy(desc(boardComments.createdAt))
      .limit(100);
    const document = latest?.document ?? emptyBoardDocument();
    const mappedComments = comments.map(toComment);
    return {
      ...toSummary(row, document.nodes.length),
      document,
      comments: mappedComments,
      commentCountsByNode: countCommentsByNode(mappedComments),
    };
  }

  return {
    async listBoards(
      actor: BoardActor,
      options: { projectId: string; includeArchived?: boolean },
    ): Promise<BoardSummary[]> {
      await assertProjectAccessForActor(actor, options.projectId);
      const rows = await database
        .select()
        .from(boards)
        .where(
          and(
            eq(boards.projectId, options.projectId),
            options.includeArchived ? undefined : isNull(boards.archivedAt),
          ),
        )
        .orderBy(desc(boards.updatedAt));

      const results: BoardSummary[] = [];
      for (const row of rows) {
        const [latest] = await database
          .select({ document: boardVersions.document })
          .from(boardVersions)
          .where(
            and(
              eq(boardVersions.boardId, row.id),
              eq(boardVersions.version, row.currentVersion),
            ),
          )
          .limit(1);
        results.push(toSummary(row, latest?.document.nodes.length ?? 0));
      }
      return results;
    },

    async createBoard(
      input: CreateBoardInput,
    ): Promise<{ board: BoardDetail; version: BoardVersionRecord }> {
      if (input.actor) {
        await assertProjectAccessForActor(input.actor, input.projectId);
      } else if (input.agentId) {
        await assertProjectAccessForAgent(input.agentId, input.projectId);
      }

      const title = sanitizeBoardTitle(input.title);
      const document = sanitizeBoardDocument(
        input.document ?? emptyBoardDocument(),
      );
      const now = new Date();
      const boardId = `brd_${randomUUID()}`;
      const versionId = `brdv_${randomUUID()}`;

      await database.transaction(async (tx) => {
        await tx.insert(boards).values({
          id: boardId,
          projectId: input.projectId,
          title,
          currentVersion: 1,
          createdByKind: input.createdByKind,
          createdById: input.createdById,
          lastEditedByKind: input.createdByKind,
          lastEditedById: input.createdById,
          lastEditedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        await tx.insert(boardVersions).values({
          id: versionId,
          boardId,
          version: 1,
          document,
          authorKind: input.createdByKind,
          authorId: input.createdById,
          reason: input.reason ?? "criação inicial",
          createdAt: now,
        });
      });

      const [boardRow] = await database
        .select()
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1);
      const [versionRow] = await database
        .select()
        .from(boardVersions)
        .where(eq(boardVersions.id, versionId))
        .limit(1);

      return {
        board: await loadBoardDetail(boardRow!),
        version: toVersion(versionRow!),
      };
    },

    async canAccessBoard(actor: BoardActor, boardId: string): Promise<boolean> {
      const [row] = await database
        .select()
        .from(boards)
        .where(and(eq(boards.id, boardId), isNull(boards.archivedAt)))
        .limit(1);
      if (!row) return false;
      try {
        await assertProjectAccessForActor(actor, row.projectId);
        return true;
      } catch {
        return false;
      }
    },

    async getBoard(actor: BoardActor, boardId: string): Promise<BoardDetail> {
      const [row] = await database
        .select()
        .from(boards)
        .where(and(eq(boards.id, boardId), isNull(boards.archivedAt)))
        .limit(1);
      if (!row) throw new BoardNotFoundError();
      await assertProjectAccessForActor(actor, row.projectId);
      return loadBoardDetail(row);
    },

    async getBoardForAgent(
      agentId: string,
      boardId: string,
    ): Promise<BoardDetail> {
      const [row] = await database
        .select()
        .from(boards)
        .where(and(eq(boards.id, boardId), isNull(boards.archivedAt)))
        .limit(1);
      if (!row) throw new BoardNotFoundError();
      await assertProjectAccessForAgent(agentId, row.projectId);
      return loadBoardDetail(row);
    },

    /** Internal system read for Yjs room hydration (caller already checked access). */
    async getBoardInternal(boardId: string): Promise<BoardDetail | null> {
      const [row] = await database
        .select()
        .from(boards)
        .where(and(eq(boards.id, boardId), isNull(boards.archivedAt)))
        .limit(1);
      if (!row) return null;
      return loadBoardDetail(row);
    },

    async updateDocument(
      input: UpdateBoardDocumentInput,
    ): Promise<{ board: BoardDetail; version: BoardVersionRecord }> {
      const [existing] = await database
        .select()
        .from(boards)
        .where(and(eq(boards.id, input.boardId), isNull(boards.archivedAt)))
        .limit(1);
      if (!existing) throw new BoardNotFoundError();

      if (input.actor) {
        await assertProjectAccessForActor(input.actor, existing.projectId);
      } else if (input.agentId) {
        await assertProjectAccessForAgent(input.agentId, existing.projectId);
      }

      const document = sanitizeBoardDocument(input.document);
      const nextTitle =
        input.title !== undefined
          ? sanitizeBoardTitle(input.title)
          : existing.title;
      const now = new Date();
      const nextVersion = input.expectedVersion + 1;
      const versionId = `brdv_${randomUUID()}`;

      await database.transaction(async (tx) => {
        const updated = await tx
          .update(boards)
          .set({
            title: nextTitle,
            currentVersion: nextVersion,
            lastEditedByKind: input.authorKind,
            lastEditedById: input.authorId,
            lastEditedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(boards.id, input.boardId),
              eq(boards.currentVersion, input.expectedVersion),
            ),
          )
          .returning({ id: boards.id });

        if (updated.length === 0) {
          const [fresh] = await tx
            .select({ currentVersion: boards.currentVersion })
            .from(boards)
            .where(eq(boards.id, input.boardId))
            .limit(1);
          throw new BoardVersionConflictError(
            input.expectedVersion,
            fresh?.currentVersion ?? existing.currentVersion,
          );
        }

        await tx.insert(boardVersions).values({
          id: versionId,
          boardId: input.boardId,
          version: nextVersion,
          document,
          authorKind: input.authorKind,
          authorId: input.authorId,
          reason: input.reason ?? null,
          createdAt: now,
        });
      });

      const [boardRow] = await database
        .select()
        .from(boards)
        .where(eq(boards.id, input.boardId))
        .limit(1);
      const [versionRow] = await database
        .select()
        .from(boardVersions)
        .where(eq(boardVersions.id, versionId))
        .limit(1);

      return {
        board: await loadBoardDetail(boardRow!),
        version: toVersion(versionRow!),
      };
    },

    async listVersions(
      actor: BoardActor,
      boardId: string,
    ): Promise<BoardVersionRecord[]> {
      const [row] = await database
        .select()
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1);
      if (!row) throw new BoardNotFoundError();
      await assertProjectAccessForActor(actor, row.projectId);

      const versions = await database
        .select()
        .from(boardVersions)
        .where(eq(boardVersions.boardId, boardId))
        .orderBy(desc(boardVersions.version))
        .limit(100);
      return versions.map(toVersion);
    },

    async restoreVersion(
      actor: BoardActor,
      boardId: string,
      targetVersion: number,
    ): Promise<{ board: BoardDetail; version: BoardVersionRecord }> {
      const current = await this.getBoard(actor, boardId);
      const [target] = await database
        .select()
        .from(boardVersions)
        .where(
          and(
            eq(boardVersions.boardId, boardId),
            eq(boardVersions.version, targetVersion),
          ),
        )
        .limit(1);
      if (!target) {
        throw new BoardNotFoundError(
          `Versão v${targetVersion} não encontrada neste quadro.`,
        );
      }
      return this.updateDocument({
        boardId,
        expectedVersion: current.currentVersion,
        document: target.document,
        authorKind: "person",
        authorId: actor.id,
        reason: `restauração da versão v${targetVersion}`,
        actor,
      });
    },

    async createComment(input: {
      actor: BoardActor;
      boardId: string;
      nodeId: string;
      text: string;
      parentId?: string | null;
      authorKind?: "person" | "agent";
      status?: BoardCommentStatus;
    }): Promise<BoardCommentRecord> {
      await this.getBoard(input.actor, input.boardId);
      const id = `brdc_${randomUUID()}`;
      const now = new Date();
      const [row] = await database
        .insert(boardComments)
        .values({
          id,
          boardId: input.boardId,
          nodeId: input.nodeId,
          parentId: input.parentId ?? null,
          authorId: input.actor.id,
          authorKind: input.authorKind ?? "person",
          text: input.text.trim(),
          status: input.status ?? "open",
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return toComment(row!);
    },

    async resolveComment(input: {
      actor: BoardActor;
      boardId: string;
      commentId: string;
      resolved: boolean;
    }): Promise<BoardCommentRecord> {
      await this.getBoard(input.actor, input.boardId);
      const now = new Date();
      const [row] = await database
        .update(boardComments)
        .set({
          resolvedAt: input.resolved ? now : null,
          updatedAt: now,
        })
        .where(
          and(
            eq(boardComments.id, input.commentId),
            eq(boardComments.boardId, input.boardId),
          ),
        )
        .returning();
      if (!row) {
        throw new BoardNotFoundError("Comentário não encontrado neste quadro.");
      }
      return toComment(row);
    },

    /**
     * Q3: Atomically claims the `@agent` mention trigger for a comment in Postgres
     * so duplicate requests or retries never invoke the agent twice for the same comment.
     */
    async claimCommentAgentTrigger(commentId: string): Promise<boolean> {
      const claimed = await database
        .update(boardComments)
        .set({ agentTriggered: true, updatedAt: sql`now()` })
        .where(
          and(
            eq(boardComments.id, commentId),
            eq(boardComments.agentTriggered, false),
          ),
        )
        .returning({ id: boardComments.id });
      return claimed.length > 0;
    },

    async updateCommentStatus(input: {
      commentId: string;
      status: BoardCommentStatus;
      appliedVersion?: number | null;
      error?: string | null;
    }): Promise<BoardCommentRecord | null> {
      const [row] = await database
        .update(boardComments)
        .set({
          status: input.status,
          ...(input.appliedVersion !== undefined
            ? { appliedVersion: input.appliedVersion }
            : {}),
          ...(input.error !== undefined ? { error: input.error } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(boardComments.id, input.commentId))
        .returning();
      return row ? toComment(row) : null;
    },
  };
}
