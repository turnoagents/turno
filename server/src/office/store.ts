import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  computeOfficeDiff,
  extractMentions,
  MAX_YJS_STATE_BYTES,
  type OfficeAccessRole,
  type OfficeActorKind,
  type OfficeAgentConflict,
  type OfficeCommentAnchor,
  type OfficeCommentRecord,
  type OfficeContentSnapshot,
  type OfficeDocumentRecord,
  type OfficeFileKind,
  type OfficeShareRecord,
  type OfficeShareRole,
  type OfficeShareScope,
  type OfficeSheetLockRecord,
  type OfficeVersionRecord,
  officeMimeTypeForKind,
  SHEET_LOCK_TTL_SECONDS,
} from "../../../shared/office.js";
import type { Database } from "../db/client.js";
import {
  agents,
  channelAgents,
  channelMemberships,
  channels,
  projectAgents,
  projectMembers,
  projects,
  revokedAccess,
  users,
} from "../db/schema/core.js";
import { agentProfiles } from "../db/schema/coworker.js";
import {
  officeDocumentComments,
  officeDocumentShares,
  officeDocuments,
  officeDocumentVersions,
  officeSheetLocks,
} from "../db/schema/office.js";
import { serializeOfficeSnapshotText } from "../learning/draft-edits.js";

export interface OfficeActorContext {
  id: string;
  name: string;
  kind: OfficeActorKind;
  projectIds?: string[];
  channelIds?: string[];
  workspaceMemberIds?: string[];
}

export class OfficeStoreError extends Error {
  readonly status: number;
  readonly code: string;
  readonly conflict?: OfficeAgentConflict;

  constructor(
    status: number,
    code: string,
    message: string,
    conflict?: OfficeAgentConflict,
  ) {
    super(message);
    this.name = "OfficeStoreError";
    this.status = status;
    this.code = code;
    this.conflict = conflict;
  }
}

export type OfficeMentionCallback = (event: {
  documentId: string;
  commentId: string;
  authorId: string;
  authorName: string;
  mentions: string[];
  body: string;
}) => void | Promise<void>;

const ROLE_WEIGHT: Record<OfficeAccessRole, number> = {
  view: 1,
  comment: 2,
  edit: 3,
  owner: 4,
};

export interface OfficeStore {
  openOrCreateFromFile(input: {
    fileId: string;
    ownerId: string;
    ownerName: string;
    title: string;
    fileName: string;
    kind: OfficeFileKind;
    sizeBytes: number;
    snapshot: OfficeContentSnapshot;
    mimeType?: string;
  }): Promise<OfficeDocumentRecord>;

  getDocument(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<{
    document: OfficeDocumentRecord;
    role: OfficeAccessRole;
    shares: OfficeShareRecord[];
    locks: OfficeSheetLockRecord[];
    comments: OfficeCommentRecord[];
  }>;

  getDocumentByFileId(
    fileId: string,
    actor: OfficeActorContext,
  ): Promise<{
    document: OfficeDocumentRecord;
    role: OfficeAccessRole;
  } | null>;

  resolveAccess(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<OfficeAccessRole | null>;

  saveSnapshot(input: {
    documentId: string;
    actor: OfficeActorContext;
    snapshot: OfficeContentSnapshot;
    expectedVersion?: number;
    summaryOverride?: string;
    rejectOnHumanConflict?: boolean;
  }): Promise<{
    document: OfficeDocumentRecord;
    version: OfficeVersionRecord;
  }>;

  listVersions(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<OfficeVersionRecord[]>;

  restoreVersion(input: {
    documentId: string;
    versionNumber: number;
    actor: OfficeActorContext;
  }): Promise<{
    document: OfficeDocumentRecord;
    version: OfficeVersionRecord;
  }>;

  upsertShare(input: {
    documentId: string;
    actor: OfficeActorContext;
    scopeType: OfficeShareScope;
    scopeId: string;
    scopeLabel: string;
    role: OfficeShareRole;
  }): Promise<OfficeShareRecord>;

  removeShare(input: {
    documentId: string;
    shareId: string;
    actor: OfficeActorContext;
  }): Promise<void>;

  listShares(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<OfficeShareRecord[]>;

  addComment(input: {
    documentId: string;
    actor: OfficeActorContext;
    body: string;
    parentId?: string | null;
    anchor?: OfficeCommentAnchor | null;
  }): Promise<OfficeCommentRecord>;

  resolveComment(input: {
    documentId: string;
    commentId: string;
    actor: OfficeActorContext;
    resolved: boolean;
  }): Promise<OfficeCommentRecord>;

  listComments(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<OfficeCommentRecord[]>;

  acquireSheetLock(input: {
    documentId: string;
    sheetId: string;
    actor: OfficeActorContext;
    ttlSeconds?: number;
  }): Promise<{
    acquired: boolean;
    lock: OfficeSheetLockRecord;
  }>;

  releaseSheetLock(input: {
    documentId: string;
    sheetId: string;
    actor: OfficeActorContext;
  }): Promise<void>;

  requestSheetTurn(input: {
    documentId: string;
    sheetId: string;
    actor: OfficeActorContext;
  }): Promise<OfficeSheetLockRecord>;

  listSheetLocks(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<OfficeSheetLockRecord[]>;

  saveYjsState(input: {
    documentId: string;
    actor: OfficeActorContext;
    stateBase64: string;
  }): Promise<void>;

  loadYjsState(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<string | null>;
}

export function createOfficeStore(
  database: Database | null,
  options?: {
    onMention?: OfficeMentionCallback;
    onDraftEdited?: (edit: {
      ownerUserId: string;
      agentId?: string | null;
      draftType: "document";
      agentDraft: string;
      humanFinal: string;
    }) => void | Promise<void>;
    now?: () => Date;
  },
): OfficeStore {
  const now = options?.now ?? (() => new Date());
  const onMention = options?.onMention;
  const onDraftEdited = options?.onDraftEdited;

  // In-memory fallback backing store when database is null (unit tests).
  const memDocs = new Map<
    string,
    OfficeDocumentRecord & { yjsStateBase64?: string | null }
  >();
  const memFileIndex = new Map<string, string>();
  const memShares = new Map<string, OfficeShareRecord[]>();
  const memVersions = new Map<string, OfficeVersionRecord[]>();
  const memComments = new Map<string, OfficeCommentRecord[]>();
  const memLocks = new Map<string, OfficeSheetLockRecord>(); // key: `${docId}:${sheetId}`

  const toDocRecord = (
    row: typeof officeDocuments.$inferSelect,
  ): OfficeDocumentRecord => ({
    id: row.id,
    fileId: row.fileId,
    ownerId: row.ownerId,
    title: row.title,
    fileName: row.fileName,
    kind: row.kind,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    readOnly: row.readOnly,
    currentVersion: row.currentVersion,
    snapshot: row.snapshot,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });

  const toShareRecord = (
    row: typeof officeDocumentShares.$inferSelect,
  ): OfficeShareRecord => ({
    id: row.id,
    documentId: row.documentId,
    scopeType: row.scopeType,
    scopeId: row.scopeId,
    scopeLabel: row.scopeLabel,
    role: row.role,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  });

  const toVersionRecord = (
    row: typeof officeDocumentVersions.$inferSelect,
  ): OfficeVersionRecord => ({
    id: row.id,
    documentId: row.documentId,
    versionNumber: row.versionNumber,
    actorId: row.actorId,
    actorName: row.actorName,
    actorKind: row.actorKind,
    summary: row.summary,
    diff: row.diff,
    snapshot: row.snapshot,
    createdAt: row.createdAt.toISOString(),
  });

  const toCommentRecord = (
    row: typeof officeDocumentComments.$inferSelect,
  ): OfficeCommentRecord => ({
    id: row.id,
    documentId: row.documentId,
    parentId: row.parentId ?? null,
    authorId: row.authorId,
    authorName: row.authorName,
    authorKind: row.authorKind,
    body: row.body,
    mentions: row.mentions ?? [],
    anchor: row.anchor ?? null,
    resolved: row.resolved,
    resolvedBy: row.resolvedBy ?? null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  });

  const toLockRecord = (
    row: typeof officeSheetLocks.$inferSelect,
  ): OfficeSheetLockRecord => ({
    documentId: row.documentId,
    sheetId: row.sheetId,
    holderId: row.holderId,
    holderName: row.holderName,
    holderKind: row.holderKind,
    acquiredAt: row.acquiredAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    requestedBy: row.requestedBy ?? [],
  });

  async function fetchRawDoc(
    documentId: string,
  ): Promise<OfficeDocumentRecord | null> {
    if (!database) {
      return memDocs.get(documentId) ?? null;
    }
    const rows = await database
      .select()
      .from(officeDocuments)
      .where(eq(officeDocuments.id, documentId))
      .limit(1);
    return rows[0] ? toDocRecord(rows[0]) : null;
  }

  async function fetchRawShares(
    documentId: string,
  ): Promise<OfficeShareRecord[]> {
    if (!database) {
      return [...(memShares.get(documentId) ?? [])];
    }
    const rows = await database
      .select()
      .from(officeDocumentShares)
      .where(eq(officeDocumentShares.documentId, documentId));
    return rows.map(toShareRecord);
  }

  async function resolveAccess(
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<OfficeAccessRole | null> {
    const doc = await fetchRawDoc(documentId);
    if (!doc) return null;
    if (doc.ownerId === actor.id) return "owner";

    const shares = await fetchRawShares(documentId);
    let best: OfficeAccessRole | null = null;
    const projectSet = new Set(actor.projectIds ?? []);
    const channelSet = new Set(actor.channelIds ?? []);

    for (const share of shares) {
      const matched =
        (share.scopeType === "person" && share.scopeId === actor.id) ||
        (share.scopeType === "project" && projectSet.has(share.scopeId)) ||
        (share.scopeType === "channel" && channelSet.has(share.scopeId));
      if (!matched) continue;
      if (!best || ROLE_WEIGHT[share.role] > ROLE_WEIGHT[best]) {
        best = share.role;
      }
    }
    return best;
  }

  async function requireRole(
    documentId: string,
    actor: OfficeActorContext,
    minimum: OfficeAccessRole,
  ): Promise<{ doc: OfficeDocumentRecord; role: OfficeAccessRole }> {
    const doc = await fetchRawDoc(documentId);
    if (!doc) {
      throw new OfficeStoreError(404, "NOT_FOUND", "Documento não encontrado.");
    }
    const role = await resolveAccess(documentId, actor);
    if (!role) {
      // Security: return 404 (not 403) so unauthorized actors cannot enumerate documents.
      throw new OfficeStoreError(404, "NOT_FOUND", "Documento não encontrado.");
    }
    if (ROLE_WEIGHT[role] < ROLE_WEIGHT[minimum]) {
      throw new OfficeStoreError(
        403,
        "FORBIDDEN",
        "Você não tem permissão para essa ação neste documento.",
      );
    }
    return { doc, role };
  }

  async function assertShareTargetAllowed(
    actor: OfficeActorContext,
    scopeType: OfficeShareScope,
    scopeId: string,
  ): Promise<void> {
    const notFound = () =>
      new OfficeStoreError(
        404,
        "NOT_FOUND",
        "Destino de compartilhamento não encontrado.",
      );

    if (!database) {
      if (scopeType === "project") {
        if (!(actor.projectIds ?? []).includes(scopeId)) throw notFound();
        return;
      }
      if (scopeType === "channel") {
        if (!(actor.channelIds ?? []).includes(scopeId)) throw notFound();
        return;
      }
      if (scopeType === "person" && actor.workspaceMemberIds !== undefined) {
        if (!actor.workspaceMemberIds.includes(scopeId)) throw notFound();
      }
      return;
    }

    if (scopeType === "project") {
      const projRows = await database
        .select({ id: projects.id, ownerUserId: projects.ownerUserId })
        .from(projects)
        .where(eq(projects.id, scopeId))
        .limit(1);
      const proj = projRows[0];
      if (!proj) throw notFound();
      if (proj.ownerUserId === actor.id) return;
      if (actor.kind === "agent") {
        const agentRows = await database
          .select({ projectId: projectAgents.projectId })
          .from(projectAgents)
          .where(
            and(
              eq(projectAgents.projectId, scopeId),
              eq(projectAgents.agentId, actor.id),
            ),
          )
          .limit(1);
        if (agentRows[0]) return;
      } else {
        const memberRows = await database
          .select({ projectId: projectMembers.projectId })
          .from(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, scopeId),
              eq(projectMembers.userId, actor.id),
            ),
          )
          .limit(1);
        if (memberRows[0]) return;
      }
      throw notFound();
    }

    if (scopeType === "channel") {
      const chanRows = await database
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.id, scopeId), isNull(channels.deletedAt)))
        .limit(1);
      if (!chanRows[0]) throw notFound();
      if (actor.kind === "agent") {
        const agentRows = await database
          .select({ channelId: channelAgents.channelId })
          .from(channelAgents)
          .where(
            and(
              eq(channelAgents.channelId, scopeId),
              eq(channelAgents.agentId, actor.id),
            ),
          )
          .limit(1);
        if (agentRows[0]) return;
      } else {
        const memberRows = await database
          .select({ channelId: channelMemberships.channelId })
          .from(channelMemberships)
          .where(
            and(
              eq(channelMemberships.channelId, scopeId),
              eq(channelMemberships.userId, actor.id),
            ),
          )
          .limit(1);
        if (memberRows[0]) return;
      }
      throw notFound();
    }

    // scopeType === "person" (workspace user or accessible agent)
    const userRows = await database
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, scopeId))
      .limit(1);
    if (userRows[0]) {
      const revokedRows = await database
        .select({ email: revokedAccess.email })
        .from(revokedAccess)
        .where(
          sql`lower(${revokedAccess.email}) = ${userRows[0].email.toLowerCase()}`,
        )
        .limit(1);
      if (revokedRows[0]) throw notFound();
      return;
    }

    const agentRows = await database
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, scopeId))
      .limit(1);
    if (agentRows[0]) {
      const profileRows = await database
        .select({
          visibility: agentProfiles.visibility,
          ownerUserId: agentProfiles.ownerUserId,
          deletedAt: agentProfiles.deletedAt,
        })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, scopeId))
        .limit(1);
      const profile = profileRows[0];
      if (profile) {
        if (profile.deletedAt !== null) throw notFound();
        if (
          profile.visibility === "private" &&
          profile.ownerUserId !== actor.id
        ) {
          throw notFound();
        }
      }
      return;
    }

    throw notFound();
  }

  async function fetchActiveLocks(
    documentId: string,
  ): Promise<OfficeSheetLockRecord[]> {
    const currentMs = now().getTime();
    if (!database) {
      const result: OfficeSheetLockRecord[] = [];
      for (const [k, lock] of memLocks.entries()) {
        if (lock.documentId !== documentId) continue;
        if (Date.parse(lock.expiresAt) <= currentMs) {
          memLocks.delete(k);
        } else {
          result.push(lock);
        }
      }
      return result;
    }

    const rows = await database
      .select()
      .from(officeSheetLocks)
      .where(eq(officeSheetLocks.documentId, documentId));
    return rows
      .map(toLockRecord)
      .filter((lock) => Date.parse(lock.expiresAt) > currentMs);
  }

  async function fetchRawComments(
    documentId: string,
  ): Promise<OfficeCommentRecord[]> {
    if (!database) {
      return [...(memComments.get(documentId) ?? [])];
    }
    const rows = await database
      .select()
      .from(officeDocumentComments)
      .where(eq(officeDocumentComments.documentId, documentId));
    return rows.map(toCommentRecord);
  }

  async function fetchLatestVersion(
    documentId: string,
  ): Promise<OfficeVersionRecord | null> {
    if (!database) {
      const list = memVersions.get(documentId) ?? [];
      return list[list.length - 1] ?? null;
    }
    const rows = await database
      .select()
      .from(officeDocumentVersions)
      .where(eq(officeDocumentVersions.documentId, documentId))
      .orderBy(desc(officeDocumentVersions.versionNumber))
      .limit(1);
    return rows[0] ? toVersionRecord(rows[0]) : null;
  }

  return {
    async openOrCreateFromFile(input) {
      const existingId = database
        ? (
            await database
              .select({ id: officeDocuments.id })
              .from(officeDocuments)
              .where(eq(officeDocuments.fileId, input.fileId))
              .limit(1)
          )[0]?.id
        : memFileIndex.get(input.fileId);

      if (existingId) {
        const existing = await fetchRawDoc(existingId);
        if (existing) return existing;
      }

      const id = `off_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const timestamp = now();
      const mimeType = input.mimeType ?? officeMimeTypeForKind(input.kind);
      const readOnly = input.kind === "pptx";

      const doc: OfficeDocumentRecord = {
        id,
        fileId: input.fileId,
        ownerId: input.ownerId,
        title: input.title,
        fileName: input.fileName,
        kind: input.kind,
        mimeType,
        sizeBytes: input.sizeBytes,
        readOnly,
        currentVersion: 1,
        snapshot: input.snapshot,
        createdAt: timestamp.toISOString(),
        updatedAt: timestamp.toISOString(),
      };

      const v1: OfficeVersionRecord = {
        id: `offv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        documentId: id,
        versionNumber: 1,
        actorId: input.ownerId,
        actorName: input.ownerName,
        actorKind: "user",
        summary: "Versão inicial",
        diff: { summary: "Versão inicial", cellChanges: [], docChanges: [] },
        snapshot: input.snapshot,
        createdAt: timestamp.toISOString(),
      };

      if (!database) {
        memDocs.set(id, doc);
        memFileIndex.set(input.fileId, id);
        memVersions.set(id, [v1]);
        memShares.set(id, []);
        memComments.set(id, []);
        return doc;
      }

      await database.insert(officeDocuments).values({
        id: doc.id,
        fileId: doc.fileId,
        ownerId: doc.ownerId,
        title: doc.title,
        fileName: doc.fileName,
        kind: doc.kind,
        mimeType: doc.mimeType,
        sizeBytes: doc.sizeBytes,
        readOnly: doc.readOnly,
        currentVersion: 1,
        snapshot: doc.snapshot,
        createdAt: timestamp,
        updatedAt: timestamp,
      });

      await database.insert(officeDocumentVersions).values({
        id: v1.id,
        documentId: doc.id,
        versionNumber: 1,
        actorId: v1.actorId,
        actorName: v1.actorName,
        actorKind: v1.actorKind,
        summary: v1.summary,
        diff: v1.diff,
        snapshot: v1.snapshot,
        createdAt: timestamp,
      });

      return doc;
    },

    async getDocument(documentId, actor) {
      const { doc, role } = await requireRole(documentId, actor, "view");
      const [shares, locks, comments] = await Promise.all([
        fetchRawShares(documentId),
        fetchActiveLocks(documentId),
        fetchRawComments(documentId),
      ]);
      return { document: doc, role, shares, locks, comments };
    },

    async getDocumentByFileId(fileId, actor) {
      let docId: string | undefined;
      if (!database) {
        docId = memFileIndex.get(fileId);
      } else {
        const rows = await database
          .select({ id: officeDocuments.id })
          .from(officeDocuments)
          .where(eq(officeDocuments.fileId, fileId))
          .limit(1);
        docId = rows[0]?.id;
      }
      if (!docId) return null;
      const role = await resolveAccess(docId, actor);
      if (!role) return null;
      const doc = await fetchRawDoc(docId);
      if (!doc) return null;
      return { document: doc, role };
    },

    resolveAccess,

    async saveSnapshot(input) {
      const { doc } = await requireRole(input.documentId, input.actor, "edit");
      if (doc.readOnly || doc.kind === "pptx") {
        throw new OfficeStoreError(
          403,
          "READ_ONLY",
          "Este arquivo é somente visualização.",
        );
      }

      // Human-wins conflict protection when an agent attempts to overwrite a newer human edit.
      if (
        input.actor.kind === "agent" &&
        input.rejectOnHumanConflict !== false &&
        input.expectedVersion !== undefined &&
        input.expectedVersion < doc.currentVersion
      ) {
        const latest = await fetchLatestVersion(doc.id);
        if (latest && latest.actorKind === "user") {
          const diff = computeOfficeDiff(doc.snapshot, input.snapshot);
          const firstCell = diff.cellChanges[0];
          const firstDoc = diff.docChanges[0];
          const conflict: OfficeAgentConflict = {
            id: `conf_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
            documentId: doc.id,
            agentId: input.actor.id,
            agentName: input.actor.name,
            target: firstCell
              ? `${firstCell.sheetName}!${firstCell.cell}`
              : (firstDoc?.blockId ?? "documento"),
            humanValue: firstCell?.before ?? firstDoc?.before ?? "",
            agentProposedValue: firstCell?.after ?? firstDoc?.after ?? "",
            createdAt: now().toISOString(),
          };
          throw new OfficeStoreError(
            409,
            "AGENT_CONFLICT",
            "A edição da pessoa foi mantida porque o documento mudou enquanto o agente escrevia.",
            conflict,
          );
        }
      }

      // Optimistic concurrency check for human saves (e.g. offline queue flush):
      // require exact version match so stale or future versions never overwrite.
      if (
        input.actor.kind === "user" &&
        input.expectedVersion !== undefined &&
        input.expectedVersion !== doc.currentVersion
      ) {
        throw new OfficeStoreError(
          409,
          "VERSION_CONFLICT",
          "O documento mudou no servidor enquanto você editava. Sua cópia local foi mantida.",
        );
      }

      const previousVersion =
        onDraftEdited && input.actor.kind === "user"
          ? await fetchLatestVersion(doc.id)
          : null;
      const notifyDraftEdit = () => {
        if (
          onDraftEdited &&
          input.actor.kind === "user" &&
          previousVersion &&
          previousVersion.actorKind === "agent"
        ) {
          void Promise.resolve(
            onDraftEdited({
              ownerUserId: input.actor.id,
              agentId: previousVersion.actorId,
              draftType: "document",
              agentDraft: serializeOfficeSnapshotText(previousVersion.snapshot),
              humanFinal: serializeOfficeSnapshotText(input.snapshot),
            }),
          ).catch(() => undefined);
        }
      };

      if (!database) {
        const diff = computeOfficeDiff(doc.snapshot, input.snapshot);
        const nextVersion = doc.currentVersion + 1;
        const timestamp = now();
        const summary = input.summaryOverride ?? diff.summary;

        const updatedDoc: OfficeDocumentRecord = {
          ...doc,
          currentVersion: nextVersion,
          snapshot: input.snapshot,
          updatedAt: timestamp.toISOString(),
        };

        const version: OfficeVersionRecord = {
          id: `offv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          documentId: doc.id,
          versionNumber: nextVersion,
          actorId: input.actor.id,
          actorName: input.actor.name,
          actorKind: input.actor.kind,
          summary,
          diff: { ...diff, summary },
          snapshot: input.snapshot,
          createdAt: timestamp.toISOString(),
        };

        const prev = memDocs.get(doc.id);
        memDocs.set(doc.id, {
          ...updatedDoc,
          yjsStateBase64: prev?.yjsStateBase64,
        });
        const list = memVersions.get(doc.id) ?? [];
        list.push(version);
        memVersions.set(doc.id, list);
        notifyDraftEdit();
        return { document: updatedDoc, version };
      }

      const saved = await database.transaction(async (tx) => {
        const timestamp = now();

        // Atomic compare-and-swap on `current_version` inside the transaction so
        // concurrent saves with the same expectedVersion never produce 500 or diverge
        // between `office_documents` and `office_document_versions`.
        const expected =
          input.actor.kind === "user" && input.expectedVersion !== undefined
            ? input.expectedVersion
            : undefined;

        const updatedRows =
          expected !== undefined
            ? await tx
                .update(officeDocuments)
                .set({
                  currentVersion: sql`${officeDocuments.currentVersion} + 1`,
                  snapshot: input.snapshot,
                  updatedAt: timestamp,
                })
                .where(
                  and(
                    eq(officeDocuments.id, doc.id),
                    eq(officeDocuments.currentVersion, expected),
                  ),
                )
                .returning()
            : await tx
                .update(officeDocuments)
                .set({
                  currentVersion: sql`${officeDocuments.currentVersion} + 1`,
                  snapshot: input.snapshot,
                  updatedAt: timestamp,
                })
                .where(eq(officeDocuments.id, doc.id))
                .returning();

        const updatedRow = updatedRows[0];
        if (!updatedRow) {
          throw new OfficeStoreError(
            409,
            "VERSION_CONFLICT",
            "O documento mudou no servidor enquanto você editava. Sua cópia local foi mantida.",
          );
        }

        const diff = computeOfficeDiff(doc.snapshot, input.snapshot);
        const summary = input.summaryOverride ?? diff.summary;
        const updatedDoc = toDocRecord(updatedRow);

        const version: OfficeVersionRecord = {
          id: `offv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          documentId: doc.id,
          versionNumber: updatedDoc.currentVersion,
          actorId: input.actor.id,
          actorName: input.actor.name,
          actorKind: input.actor.kind,
          summary,
          diff: { ...diff, summary },
          snapshot: input.snapshot,
          createdAt: timestamp.toISOString(),
        };

        await tx.insert(officeDocumentVersions).values({
          id: version.id,
          documentId: doc.id,
          versionNumber: version.versionNumber,
          actorId: version.actorId,
          actorName: version.actorName,
          actorKind: version.actorKind,
          summary: version.summary,
          diff: version.diff,
          snapshot: version.snapshot,
          createdAt: timestamp,
        });

        return { document: updatedDoc, version };
      });
      notifyDraftEdit();
      return saved;
    },

    async listVersions(documentId, actor) {
      await requireRole(documentId, actor, "view");
      if (!database) {
        return [...(memVersions.get(documentId) ?? [])].reverse();
      }
      const rows = await database
        .select()
        .from(officeDocumentVersions)
        .where(eq(officeDocumentVersions.documentId, documentId))
        .orderBy(desc(officeDocumentVersions.versionNumber));
      return rows.map(toVersionRecord);
    },

    async restoreVersion(input) {
      const { doc } = await requireRole(input.documentId, input.actor, "edit");
      const versions = await this.listVersions(input.documentId, input.actor);
      const target = versions.find(
        (v) => v.versionNumber === input.versionNumber,
      );
      if (!target) {
        throw new OfficeStoreError(
          404,
          "VERSION_NOT_FOUND",
          "Versão não encontrada.",
        );
      }
      return this.saveSnapshot({
        documentId: doc.id,
        actor: input.actor,
        snapshot: target.snapshot,
        summaryOverride: `Restaurou versão ${input.versionNumber}`,
        rejectOnHumanConflict: false,
      });
    },

    async upsertShare(input) {
      const { doc } = await requireRole(input.documentId, input.actor, "edit");
      if (input.scopeType === "person" && input.scopeId === doc.ownerId) {
        throw new OfficeStoreError(
          403,
          "OWNER_PROTECTED",
          "Não é possível alterar o acesso do dono do arquivo.",
        );
      }
      await assertShareTargetAllowed(
        input.actor,
        input.scopeType,
        input.scopeId,
      );
      const timestamp = now();
      const id = `offs_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const record: OfficeShareRecord = {
        id,
        documentId: input.documentId,
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        scopeLabel: input.scopeLabel,
        role: input.role,
        createdBy: input.actor.id,
        createdAt: timestamp.toISOString(),
      };

      if (!database) {
        const list = memShares.get(input.documentId) ?? [];
        const existingIdx = list.findIndex(
          (s) => s.scopeType === input.scopeType && s.scopeId === input.scopeId,
        );
        if (existingIdx >= 0) {
          list[existingIdx] = {
            ...list[existingIdx],
            role: input.role,
            scopeLabel: input.scopeLabel,
          };
          memShares.set(input.documentId, list);
          return list[existingIdx];
        }
        list.push(record);
        memShares.set(input.documentId, list);
        return record;
      }

      const existing = await database
        .select()
        .from(officeDocumentShares)
        .where(
          and(
            eq(officeDocumentShares.documentId, input.documentId),
            eq(officeDocumentShares.scopeType, input.scopeType),
            eq(officeDocumentShares.scopeId, input.scopeId),
          ),
        )
        .limit(1);

      if (existing[0]) {
        await database
          .update(officeDocumentShares)
          .set({ role: input.role, scopeLabel: input.scopeLabel })
          .where(eq(officeDocumentShares.id, existing[0].id));
        return {
          ...toShareRecord(existing[0]),
          role: input.role,
          scopeLabel: input.scopeLabel,
        };
      }

      await database.insert(officeDocumentShares).values({
        id: record.id,
        documentId: record.documentId,
        scopeType: record.scopeType,
        scopeId: record.scopeId,
        scopeLabel: record.scopeLabel,
        role: record.role,
        createdBy: record.createdBy,
        createdAt: timestamp,
      });
      return record;
    },

    async removeShare(input) {
      const { doc } = await requireRole(input.documentId, input.actor, "edit");
      const currentShares = await fetchRawShares(input.documentId);
      const target = currentShares.find((s) => s.id === input.shareId);
      if (
        target &&
        target.scopeType === "person" &&
        target.scopeId === doc.ownerId
      ) {
        throw new OfficeStoreError(
          403,
          "OWNER_PROTECTED",
          "Não é possível remover o dono do arquivo.",
        );
      }
      if (!database) {
        const list = (memShares.get(input.documentId) ?? []).filter(
          (s) => s.id !== input.shareId,
        );
        memShares.set(input.documentId, list);
        return;
      }
      await database
        .delete(officeDocumentShares)
        .where(
          and(
            eq(officeDocumentShares.id, input.shareId),
            eq(officeDocumentShares.documentId, input.documentId),
          ),
        );
    },

    async listShares(documentId, actor) {
      await requireRole(documentId, actor, "view");
      return fetchRawShares(documentId);
    },

    async addComment(input) {
      await requireRole(input.documentId, input.actor, "comment");
      const timestamp = now();
      const mentions = extractMentions(input.body);
      const record: OfficeCommentRecord = {
        id: `offc_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        documentId: input.documentId,
        parentId: input.parentId ?? null,
        authorId: input.actor.id,
        authorName: input.actor.name,
        authorKind: input.actor.kind,
        body: input.body,
        mentions,
        anchor: input.anchor ?? null,
        resolved: false,
        resolvedBy: null,
        resolvedAt: null,
        createdAt: timestamp.toISOString(),
      };

      if (!database) {
        const list = memComments.get(input.documentId) ?? [];
        list.push(record);
        memComments.set(input.documentId, list);
      } else {
        await database.insert(officeDocumentComments).values({
          id: record.id,
          documentId: record.documentId,
          parentId: record.parentId,
          authorId: record.authorId,
          authorName: record.authorName,
          authorKind: record.authorKind,
          body: record.body,
          mentions: record.mentions,
          anchor: record.anchor,
          resolved: false,
          createdAt: timestamp,
        });
      }

      if (mentions.length > 0 && onMention) {
        await onMention({
          documentId: input.documentId,
          commentId: record.id,
          authorId: input.actor.id,
          authorName: input.actor.name,
          mentions,
          body: input.body,
        });
      }
      return record;
    },

    async resolveComment(input) {
      await requireRole(input.documentId, input.actor, "comment");
      const timestamp = now();
      if (!database) {
        const list = memComments.get(input.documentId) ?? [];
        const found = list.find((c) => c.id === input.commentId);
        if (!found) {
          throw new OfficeStoreError(
            404,
            "COMMENT_NOT_FOUND",
            "Comentário não encontrado.",
          );
        }
        found.resolved = input.resolved;
        found.resolvedBy = input.resolved ? input.actor.id : null;
        found.resolvedAt = input.resolved ? timestamp.toISOString() : null;
        return found;
      }

      const rows = await database
        .update(officeDocumentComments)
        .set({
          resolved: input.resolved,
          resolvedBy: input.resolved ? input.actor.id : null,
          resolvedAt: input.resolved ? timestamp : null,
        })
        .where(
          and(
            eq(officeDocumentComments.id, input.commentId),
            eq(officeDocumentComments.documentId, input.documentId),
          ),
        )
        .returning();
      if (!rows[0]) {
        throw new OfficeStoreError(
          404,
          "COMMENT_NOT_FOUND",
          "Comentário não encontrado.",
        );
      }
      return toCommentRecord(rows[0]);
    },

    async listComments(documentId, actor) {
      await requireRole(documentId, actor, "view");
      return fetchRawComments(documentId);
    },

    async acquireSheetLock(input) {
      await requireRole(input.documentId, input.actor, "edit");
      const ttl = input.ttlSeconds ?? SHEET_LOCK_TTL_SECONDS;
      const current = now();
      const expires = new Date(current.getTime() + ttl * 1000);
      const key = `${input.documentId}:${input.sheetId}`;

      const activeLocks = await fetchActiveLocks(input.documentId);
      const existing = activeLocks.find((l) => l.sheetId === input.sheetId);

      if (existing && existing.holderId !== input.actor.id) {
        return { acquired: false, lock: existing };
      }

      const nextLock: OfficeSheetLockRecord = {
        documentId: input.documentId,
        sheetId: input.sheetId,
        holderId: input.actor.id,
        holderName: input.actor.name,
        holderKind: input.actor.kind,
        acquiredAt: existing?.acquiredAt ?? current.toISOString(),
        expiresAt: expires.toISOString(),
        requestedBy: existing?.requestedBy ?? [],
      };

      if (!database) {
        memLocks.set(key, nextLock);
        return { acquired: true, lock: nextLock };
      }

      const rows = await database
        .select()
        .from(officeSheetLocks)
        .where(
          and(
            eq(officeSheetLocks.documentId, input.documentId),
            eq(officeSheetLocks.sheetId, input.sheetId),
          ),
        )
        .limit(1);

      if (rows[0]) {
        await database
          .update(officeSheetLocks)
          .set({
            holderId: nextLock.holderId,
            holderName: nextLock.holderName,
            holderKind: nextLock.holderKind,
            acquiredAt: new Date(nextLock.acquiredAt),
            expiresAt: expires,
            requestedBy: nextLock.requestedBy,
          })
          .where(eq(officeSheetLocks.id, rows[0].id));
      } else {
        await database.insert(officeSheetLocks).values({
          id: `offl_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          documentId: nextLock.documentId,
          sheetId: nextLock.sheetId,
          holderId: nextLock.holderId,
          holderName: nextLock.holderName,
          holderKind: nextLock.holderKind,
          acquiredAt: current,
          expiresAt: expires,
          requestedBy: [],
        });
      }
      return { acquired: true, lock: nextLock };
    },

    async releaseSheetLock(input) {
      const { role } = await requireRole(input.documentId, input.actor, "edit");
      const key = `${input.documentId}:${input.sheetId}`;
      const active = (await fetchActiveLocks(input.documentId)).find(
        (l) => l.sheetId === input.sheetId,
      );
      if (!active) return;
      if (active.holderId !== input.actor.id && role !== "owner") {
        throw new OfficeStoreError(
          403,
          "NOT_LOCK_HOLDER",
          "Apenas quem está usando a aba ou o dono do arquivo pode liberar a vez.",
        );
      }

      if (!database) {
        memLocks.delete(key);
        return;
      }
      await database
        .delete(officeSheetLocks)
        .where(
          and(
            eq(officeSheetLocks.documentId, input.documentId),
            eq(officeSheetLocks.sheetId, input.sheetId),
          ),
        );
    },

    async requestSheetTurn(input) {
      await requireRole(input.documentId, input.actor, "edit");
      const active = (await fetchActiveLocks(input.documentId)).find(
        (l) => l.sheetId === input.sheetId,
      );
      if (!active) {
        const res = await this.acquireSheetLock(input);
        return res.lock;
      }

      const already = active.requestedBy.some(
        (r) => r.userId === input.actor.id,
      );
      const nextRequestedBy = already
        ? active.requestedBy
        : [
            ...active.requestedBy,
            {
              userId: input.actor.id,
              userName: input.actor.name,
              requestedAt: now().toISOString(),
            },
          ];

      const updated: OfficeSheetLockRecord = {
        ...active,
        requestedBy: nextRequestedBy,
      };

      if (!database) {
        memLocks.set(`${input.documentId}:${input.sheetId}`, updated);
        return updated;
      }
      await database
        .update(officeSheetLocks)
        .set({ requestedBy: nextRequestedBy })
        .where(
          and(
            eq(officeSheetLocks.documentId, input.documentId),
            eq(officeSheetLocks.sheetId, input.sheetId),
          ),
        );
      return updated;
    },

    async listSheetLocks(documentId, actor) {
      await requireRole(documentId, actor, "view");
      return fetchActiveLocks(documentId);
    },

    async saveYjsState(input) {
      await requireRole(input.documentId, input.actor, "edit");
      const decodedBytes = Buffer.from(input.stateBase64, "base64").byteLength;
      if (decodedBytes > MAX_YJS_STATE_BYTES) {
        throw new OfficeStoreError(
          413,
          "YJS_STATE_TOO_LARGE",
          "Estado colaborativo excedeu o limite máximo de 5 MB.",
        );
      }
      if (!database) {
        const prev = memDocs.get(input.documentId);
        if (prev) {
          memDocs.set(input.documentId, {
            ...prev,
            yjsStateBase64: input.stateBase64,
          });
        }
        return;
      }
      await database
        .update(officeDocuments)
        .set({ yjsStateBase64: input.stateBase64, updatedAt: now() })
        .where(eq(officeDocuments.id, input.documentId));
    },

    async loadYjsState(documentId, actor) {
      await requireRole(documentId, actor, "view");
      if (!database) {
        return memDocs.get(documentId)?.yjsStateBase64 ?? null;
      }
      const rows = await database
        .select({ yjsStateBase64: officeDocuments.yjsStateBase64 })
        .from(officeDocuments)
        .where(eq(officeDocuments.id, documentId))
        .limit(1);
      return rows[0]?.yjsStateBase64 ?? null;
    },
  };
}
