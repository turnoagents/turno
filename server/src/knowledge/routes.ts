import { createHash, randomUUID } from "node:crypto";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { AuditStore } from "../audit";
import type { AppVariables, AuthenticatedActor } from "../auth/guards";
import type { KnowledgeBase, KnowledgeDocument } from "../db/schema";
import { buildPreview } from "../files/preview";
import type { WorkQueue } from "../work/queue";
import {
  EMBEDDING_MODELS,
  MAX_BASE_BYTES,
  MAX_DOCUMENTS_PER_BASE,
  MAX_UPLOAD_BYTES,
} from "./config";
import type { DriveKnowledgeImport } from "./drive";
import { KNOWLEDGE_INGEST_KIND } from "./ingest";
import { sniffDocument } from "./sniff";
import type { KnowledgeStorage } from "./storage";
import type { KnowledgeBaseSummary, KnowledgeStore } from "./store";
import { KnowledgeError } from "./types";

export type KnowledgeRoutesDeps = {
  store: KnowledgeStore;
  storage: KnowledgeStorage;
  queue: WorkQueue;
  drive: DriveKnowledgeImport;
  audit?: AuditStore;
  /**
   * Whether this deployment has company-scoped anything. Solo does not: one person, no company,
   * so a company base is refused here as well as hidden on the screen — the screen decides what is
   * offered, this decides what is allowed.
   */
  companyAllowed?: () => Promise<boolean>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
};

type RouteContext = Context<{ Variables: AppVariables }>;
type Role = "owner" | "admin" | "member";

function roleFor(base: KnowledgeBase, actor: AuthenticatedActor): Role | null {
  if (base.ownerType === "person") {
    return base.ownerUserId === actor.id ? "owner" : null;
  }
  return actor.role === "admin" ? "admin" : "member";
}

function canManage(role: Role | null): boolean {
  return role === "owner" || role === "admin";
}

function baseJson(
  base: KnowledgeBase,
  role: Role,
  counts: { documents: number; ready: number; failed: number; bytes: number },
) {
  return {
    id: base.id,
    name: base.name,
    description: base.description,
    scope: base.ownerType,
    role,
    documents: counts.documents,
    ready: counts.ready,
    failed: counts.failed,
    bytes: counts.bytes,
    embedding: {
      provider: base.embeddingProvider,
      model: base.embeddingModel,
      dimensions: base.embeddingDimensions,
      status: base.embeddingStatus,
      error: base.embeddingError,
    },
    createdAt: base.createdAt.toISOString(),
    updatedAt: base.updatedAt.toISOString(),
  };
}

function summaryJson(summary: KnowledgeBaseSummary, role: Role) {
  return baseJson(summary, role, {
    documents: summary.documents,
    ready: summary.ready,
    failed: summary.failed,
    bytes: summary.bytes,
  });
}

function documentJson(document: KnowledgeDocument) {
  return {
    id: document.id,
    baseId: document.baseId,
    sourceType: document.sourceType,
    sourceUrl: document.sourceUrl,
    title: document.title,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    pageCount: document.pageCount,
    status: document.status,
    errorCode: document.errorCode,
    errorMessage: document.errorMessage,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

function fail(
  c: RouteContext,
  code: string,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 500 | 503,
  message: string,
) {
  return c.json({ error: { code, message } }, status);
}

async function readJson(c: RouteContext): Promise<Record<string, unknown>> {
  try {
    const value = (await c.req.json()) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new KnowledgeError(
        "knowledge.invalid_body",
        400,
        "A JSON object is required.",
      );
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof KnowledgeError) throw error;
    throw new KnowledgeError(
      "knowledge.invalid_body",
      400,
      "A JSON object is required.",
    );
  }
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") {
    throw new KnowledgeError(
      "knowledge.invalid_body",
      400,
      `${field} must be a string.`,
    );
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) {
    throw new KnowledgeError(
      "knowledge.invalid_body",
      400,
      `${field} must be between 1 and ${max} characters.`,
    );
  }
  return trimmed;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) {
    throw new KnowledgeError(
      "knowledge.invalid_body",
      400,
      `The text must be at most ${max} characters.`,
    );
  }
  return value;
}

function safeTitle(value: string): string {
  const name = value.split(/[\\/]/).pop()?.trim() || "document";
  return name.slice(0, 255);
}

function param(c: RouteContext, name: string): string {
  return c.req.param(name) ?? "";
}

export function createKnowledgeRoutes(deps: KnowledgeRoutesDeps): Hono<{
  Variables: AppVariables;
}> {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", deps.requireUser);

  const route =
    (handler: (c: RouteContext) => Promise<Response>) =>
    async (c: RouteContext) => {
      try {
        return await handler(c);
      } catch (error) {
        if (error instanceof KnowledgeError) {
          return c.json(
            { error: { code: error.code, message: error.message } },
            error.status,
          );
        }
        /*
         * The log names the error type only. A parser's message can quote the bytes it choked on,
         * and a document is somebody else's data.
         */
        console.error(
          JSON.stringify({
            type: "knowledge-route-failed",
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
        return fail(c, "knowledge.internal", 500, "That did not work.");
      }
    };

  app.get(
    "/bases",
    route(async (c) => {
      const actor = c.var.actor;
      const bases = await deps.store.listBasesForActor(actor.id);
      return c.json({
        bases: bases.map((base) =>
          summaryJson(
            base,
            base.ownerType === "person"
              ? "owner"
              : actor.role === "admin"
                ? "admin"
                : "member",
          ),
        ),
      });
    }),
  );

  app.post(
    "/bases",
    route(async (c) => {
      const actor = c.var.actor;
      const body = await readJson(c);
      const name = text(body.name, "name", 120);
      const description = optionalText(body.description, 1_000) ?? "";
      if (
        body.scope !== undefined &&
        body.scope !== "person" &&
        body.scope !== "company"
      ) {
        return fail(
          c,
          "knowledge.invalid_body",
          400,
          "scope must be person or company.",
        );
      }
      const scope = body.scope === "company" ? "company" : "person";
      if (scope === "company" && actor.role !== "admin") {
        return fail(
          c,
          "knowledge.admin_required",
          403,
          "Only an admin can create a company base.",
        );
      }
      /*
       * A COMPANY BASE NEEDS A COMPANY. Solo runs one person and no shared workspace, and the
       * person there is the administrator — so the role check above says yes while there is nobody
       * to share with. Answered as the same "only an administrator" refusal a member gets, because
       * from the caller's side it is the same fact: this deployment has no company bases.
       */
      if (
        scope === "company" &&
        deps.companyAllowed &&
        !(await deps.companyAllowed())
      ) {
        return fail(
          c,
          "knowledge.admin_required",
          403,
          "This deployment has no company bases.",
        );
      }
      const base = await deps.store.createBase({
        ownerType: scope,
        ownerUserId: scope === "person" ? actor.id : null,
        name,
        description,
        createdBy: actor.id,
      });
      return c.json(
        {
          base: baseJson(base, scope === "person" ? "owner" : "admin", {
            documents: 0,
            ready: 0,
            failed: 0,
            bytes: 0,
          }),
        },
        201,
      );
    }),
  );

  app.get(
    "/bases/:id",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const counts = await deps.store.countsForBase(base.id);
      return c.json({
        base: baseJson(base, role, counts),
      });
    }),
  );

  app.patch(
    "/bases/:id",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot change that base.",
        );
      }
      const body = await readJson(c);
      if (
        body.embeddingProvider !== undefined ||
        body.embeddingModel !== undefined ||
        body.reindex === true
      ) {
        return fail(
          c,
          "knowledge.reindex_required",
          409,
          "Changing the embedding model requires a reindex.",
        );
      }
      const updated = await deps.store.updateBase(base.id, {
        ...(body.name !== undefined
          ? { name: text(body.name, "name", 120) }
          : {}),
        ...(body.description !== undefined
          ? { description: optionalText(body.description, 1_000) ?? "" }
          : {}),
      });
      if (!updated)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const counts = await deps.store.countsForBase(updated.id);
      return c.json({
        base: baseJson(updated, role as Role, counts),
      });
    }),
  );

  app.delete(
    "/bases/:id",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot delete that base.",
        );
      }
      const documentIds = await deps.store.documentIdsForBase(base.id);
      for (const documentId of documentIds) {
        await deps.queue
          .cancel({ kind: KNOWLEDGE_INGEST_KIND, key: documentId })
          .catch(() => false);
      }
      const deleted = await deps.store.deleteBase(base.id);
      await deps.storage.removeDirectory(base.id).catch(() => undefined);
      await deps.audit
        ?.insert({
          eventType: "knowledge.deleted",
          targetType: "knowledge",
          targetId: base.id,
          actorUserId: actor.id,
          payload: { baseId: base.id, documents: deleted.paths.length },
        })
        .catch(() => undefined);
      return c.body(null, 204);
    }),
  );

  app.get(
    "/bases/:id/documents",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!roleFor(base, actor)) {
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      }
      const status = c.req.query("status");
      const allowed = ["queued", "extracting", "embedding", "ready", "failed"];
      if (status && !allowed.includes(status)) {
        return fail(
          c,
          "knowledge.invalid_status",
          400,
          "That status is not known.",
        );
      }
      const cursor = c.req.query("cursor");
      const before = cursor ? new Date(cursor) : undefined;
      if (before && Number.isNaN(before.getTime())) {
        return fail(
          c,
          "knowledge.invalid_cursor",
          400,
          "That cursor is not a date.",
        );
      }
      const limit = Number(c.req.query("limit") ?? "50");
      const page = await deps.store.listDocuments(base.id, {
        ...(status
          ? {
              status: status as
                | "queued"
                | "extracting"
                | "embedding"
                | "ready"
                | "failed",
            }
          : {}),
        ...(before ? { before } : {}),
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json({
        documents: page.documents.map(documentJson),
        nextCursor: page.nextCursor,
      });
    }),
  );

  app.post(
    "/bases/:id/documents",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot add documents to that base.",
        );
      }

      const declared = Number(c.req.header("content-length") ?? "0");
      if (
        Number.isFinite(declared) &&
        declared > MAX_UPLOAD_BYTES + 1_048_576
      ) {
        return fail(
          c,
          "knowledge.file_too_large",
          413,
          "The file is too large.",
        );
      }

      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return fail(
          c,
          "knowledge.file_required",
          400,
          "Choose a file to upload.",
        );
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return fail(
          c,
          "knowledge.file_too_large",
          413,
          "The file is too large.",
        );
      }

      const current = await deps.store.documentsInBase(base.id);
      if (current.count >= MAX_DOCUMENTS_PER_BASE) {
        return fail(
          c,
          "knowledge.base_full",
          413,
          "This base has reached its document limit.",
        );
      }
      if (current.bytes + file.size > MAX_BASE_BYTES) {
        return fail(
          c,
          "knowledge.base_too_large",
          413,
          "This base has reached its size limit.",
        );
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      const sniffed = sniffDocument(bytes, file.name);
      const documentId = randomUUID();
      const storagePath = `${base.id}/${documentId}`;
      await deps.storage.write(storagePath, bytes).catch(() => {
        throw new KnowledgeError(
          "knowledge.storage_failed",
          500,
          "The file could not be stored.",
        );
      });

      let document: KnowledgeDocument | undefined;
      try {
        document = await deps.store.createDocument({
          id: documentId,
          baseId: base.id,
          sourceType: "upload",
          title: safeTitle(file.name),
          mimeType: sniffed.mimeType,
          sizeBytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          storagePath,
          createdBy: actor.id,
        });
      } catch (error) {
        await deps.storage.remove(storagePath).catch(() => undefined);
        throw error;
      }
      if (!document) {
        await deps.storage.remove(storagePath).catch(() => undefined);
        throw new KnowledgeError(
          "knowledge.storage_failed",
          500,
          "The document could not be saved.",
        );
      }

      try {
        await deps.queue.offer({
          kind: KNOWLEDGE_INGEST_KIND,
          key: documentId,
          payload: { documentId },
        });
      } catch {
        await deps.store.deleteDocument(document.id).catch(() => undefined);
        await deps.storage.remove(storagePath).catch(() => undefined);
        throw new KnowledgeError(
          "knowledge.queue_failed",
          503,
          "The document was saved but could not be queued. Try again.",
        );
      }

      return c.json({ document: documentJson(document) }, 201);
    }),
  );

  /**
   * One document's preview, for the screen that lists them.
   *
   * The same panel the conversation uses for a delivered file draws it, so a person sees the PDF or
   * the sheet rather than a name: `buildPreview` decides from the bytes what can be rendered, and
   * nothing a browser would execute is ever returned as HTML. Access is the same rule as the list —
   * whoever can see the base sees its documents.
   */
  app.get(
    "/bases/:id/documents/:documentId/preview",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!roleFor(base, actor)) {
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      }
      const document = await deps.store.getDocument(param(c, "documentId"));
      if (!document || document.baseId !== base.id) {
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      }
      const bytes = await deps.storage
        .read(document.storagePath)
        .catch(() => null);
      if (!bytes) {
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document's file is gone.",
        );
      }
      const preview = await buildPreview({
        id: document.id,
        name: document.title,
        mimeType: document.mimeType,
        bytes,
      });
      return c.json(preview);
    }),
  );

  /** The document's bytes, for a viewer that needs the file itself (a PDF frame, a download). */
  app.get(
    "/bases/:id/documents/:documentId/content",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base || !roleFor(base, actor))
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const document = await deps.store.getDocument(param(c, "documentId"));
      if (!document || document.baseId !== base.id) {
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      }
      const bytes = await deps.storage
        .read(document.storagePath)
        .catch(() => null);
      if (!bytes)
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document's file is gone.",
        );
      return new Response(bytes as unknown as BodyInit, {
        status: 200,
        headers: documentContentHeaders(document.title, document.mimeType),
      });
    }),
  );

  app.post(
    "/bases/:id/drive/preview",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot browse that base's Drive.",
        );
      }
      const body = await readJson(c);
      if (typeof body.folderId !== "string" || !body.folderId.trim()) {
        return fail(c, "knowledge.invalid_body", 400, "Name a Drive folder.");
      }
      const preview = await deps.drive.previewFolder({
        baseId: base.id,
        actorId: actor.id,
        folderId: body.folderId.trim(),
      });
      return c.json(preview);
    }),
  );

  app.post(
    "/bases/:id/drive",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot import into that base.",
        );
      }
      const body = await readJson(c);
      if (typeof body.folderId === "string" && body.folderId.trim()) {
        const result = await deps.drive.importFolder({
          baseId: base.id,
          actorId: actor.id,
          folderId: body.folderId.trim(),
        });
        return c.json(result);
      }
      if (Array.isArray(body.fileIds)) {
        const fileIds = body.fileIds
          .filter(
            (value): value is string =>
              typeof value === "string" && value.length > 0,
          )
          .slice(0, 50);
        if (fileIds.length === 0) {
          return fail(
            c,
            "knowledge.invalid_body",
            400,
            "Name at least one Drive file.",
          );
        }
        const result = await deps.drive.importFiles({
          baseId: base.id,
          actorId: actor.id,
          files: fileIds.map((id) => ({ id, name: id, webViewLink: null })),
        });
        return c.json(result);
      }
      return fail(
        c,
        "knowledge.invalid_body",
        400,
        "Name a folder or some files.",
      );
    }),
  );

  app.post(
    "/bases/:id/reindex",
    route(async (c) => {
      const actor = c.var.actor;
      const base = await deps.store.getBase(param(c, "id"));
      if (!base)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      const role = roleFor(base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.base_not_found",
          404,
          "That base does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot reindex that base.",
        );
      }
      const body: Record<string, unknown> = await readJson(c).catch(() => ({}));
      if (body.provider !== undefined || body.model !== undefined) {
        const provider = text(body.provider, "provider", 40);
        const model = text(body.model, "model", 120);
        if (!(provider in EMBEDDING_MODELS)) {
          return fail(
            c,
            "knowledge.embedding_provider_unsupported",
            422,
            "That provider does not serve embeddings here.",
          );
        }
        await deps.store.setEmbedding(base.id, {
          provider,
          model,
          status: "none",
          error: null,
        });
      }
      const documentIds = await deps.store.documentIdsForBase(base.id);
      for (const documentId of documentIds) {
        await deps.queue
          .cancel({ kind: KNOWLEDGE_INGEST_KIND, key: documentId })
          .catch(() => false);
        await deps.store.deleteChunks(documentId);
        await deps.store.updateDocument(documentId, {
          status: "queued",
          errorCode: null,
          errorMessage: null,
          pageCount: null,
        });
        await deps.queue.offer({
          kind: KNOWLEDGE_INGEST_KIND,
          key: documentId,
          payload: { documentId },
        });
      }
      return c.json({ queued: documentIds.length });
    }),
  );

  app.get(
    "/documents/:id",
    route(async (c) => {
      const actor = c.var.actor;
      const found = await deps.store.getDocumentWithBase(param(c, "id"));
      if (!found)
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      if (!roleFor(found.base, actor)) {
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      }
      const chunks = await deps.store.countChunks(found.document.id);
      return c.json({
        document: documentJson(found.document),
        chunks,
      });
    }),
  );

  app.post(
    "/documents/:id/reprocess",
    route(async (c) => {
      const actor = c.var.actor;
      const found = await deps.store.getDocumentWithBase(param(c, "id"));
      if (!found)
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      const role = roleFor(found.base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot reprocess that document.",
        );
      }
      await deps.queue
        .cancel({ kind: KNOWLEDGE_INGEST_KIND, key: found.document.id })
        .catch(() => false);
      await deps.store.deleteChunks(found.document.id);
      await deps.store.updateDocument(found.document.id, {
        status: "queued",
        errorCode: null,
        errorMessage: null,
        pageCount: null,
      });
      await deps.queue.offer({
        kind: KNOWLEDGE_INGEST_KIND,
        key: found.document.id,
        payload: { documentId: found.document.id },
      });
      const updated = await deps.store.getDocument(found.document.id);
      return c.json({ document: updated ? documentJson(updated) : null });
    }),
  );

  app.delete(
    "/documents/:id",
    route(async (c) => {
      const actor = c.var.actor;
      const found = await deps.store.getDocumentWithBase(param(c, "id"));
      if (!found)
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      const role = roleFor(found.base, actor);
      if (!role)
        return fail(
          c,
          "knowledge.document_not_found",
          404,
          "That document does not exist.",
        );
      if (!canManage(role)) {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot delete that document.",
        );
      }
      await deps.queue
        .cancel({ kind: KNOWLEDGE_INGEST_KIND, key: found.document.id })
        .catch(() => false);
      const path = await deps.store.deleteDocument(found.document.id);
      if (path) await deps.storage.remove(path).catch(() => undefined);
      await deps.audit
        ?.insert({
          eventType: "knowledge.deleted",
          targetType: "knowledge",
          targetId: found.document.id,
          actorUserId: actor.id,
          payload: { baseId: found.base.id, documentId: found.document.id },
        })
        .catch(() => undefined);
      return c.body(null, 204);
    }),
  );

  app.get(
    "/agents/:agentId/bases",
    route(async (c) => {
      const actor = c.var.actor;
      const agentId = param(c, "agentId");
      const owner = await deps.store.agentOwner(agentId);
      if (owner !== actor.id && actor.role !== "admin") {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "You cannot change that Bot's knowledge.",
        );
      }
      return c.json({ baseIds: await deps.store.listBindings(agentId) });
    }),
  );

  app.put(
    "/agents/:agentId/bases",
    route(async (c) => {
      const actor = c.var.actor;
      const agentId = param(c, "agentId");
      /*
       * Binding a company base reaches people with no account (site visitors, WhatsApp
       * contacts), so it publishes company knowledge: an administrator decides, not the Bot owner.
       */
      if (actor.role !== "admin") {
        return fail(
          c,
          "knowledge.forbidden",
          403,
          "Only an administrator can give a Bot company knowledge.",
        );
      }
      const body = await readJson(c);
      if (!Array.isArray(body.baseIds)) {
        return fail(
          c,
          "knowledge.invalid_body",
          400,
          "baseIds must be a list.",
        );
      }
      const ids = body.baseIds
        .filter(
          (value): value is string =>
            typeof value === "string" && value.length > 0,
        )
        .slice(0, 100);
      const bases = await deps.store.companyBasesByIds(ids);
      if (bases.length !== new Set(ids).size) {
        return fail(
          c,
          "knowledge.base_not_company",
          422,
          "A Bot can only be given company bases.",
        );
      }
      await deps.store.setBindings(agentId, ids, actor.id);
      return c.json({ baseIds: await deps.store.listBindings(agentId) });
    }),
  );

  return app;
}

/**
 * ONLY KNOWN-SAFE TYPES OPEN INLINE (Atlas review, #131). These bytes are whatever somebody uploaded
 * to a base, served from the app's own origin: an HTML or SVG file opened inline would run its script
 * as the person who clicked it, so anything outside this list goes down as an attachment, typed as
 * plain bytes. The name is sent in RFC 5987 form so "Relatório.pdf" cannot break the header.
 */
const INLINE_SAFE =
  /^(application\/pdf|image\/(png|jpe?g|gif|webp)|text\/(plain|csv|markdown))$/i;

export function documentContentHeaders(
  title: string,
  mimeType: string | null | undefined,
): Record<string, string> {
  const type = (mimeType ?? "").split(";")[0]?.trim() ?? "";
  const inline = INLINE_SAFE.test(type);
  const ascii = title.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  const encoded = encodeURIComponent(title.replace(/[\r\n]/g, ""));
  return {
    "content-type": inline ? type : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
  };
}
