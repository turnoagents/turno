import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  detectOfficeFileKind,
  MAX_OFFICE_FILE_BYTES,
  OFFICE_SHARE_ROLES,
  OFFICE_SHARE_SCOPES,
  type OfficeDocumentRecord,
  officeContentSnapshotSchema,
} from "../../../shared/office.js";
import { TARGETED_EDIT_PRESETS } from "../../../shared/targeted-edit.js";
import type { AppVariables } from "../auth/guards.js";
import type { OfficeCollabHub } from "./collab.js";
import {
  exportOfficeSnapshot,
  importOfficeBuffer,
  OfficeConversionError,
  sanitizeOfficeHtml,
} from "./convert.js";
import {
  CraftToolError,
  type CraftToolsManager,
  createCraftToolsManager,
} from "./craft-tools.js";
import {
  type OfficeActorContext,
  type OfficeStore,
  OfficeStoreError,
} from "./store.js";
import {
  type OfficeTargetedEditCompleter,
  OfficeTargetedEditManager,
} from "./targeted-edit.js";

export interface OfficeRoutesDeps {
  store: OfficeStore;
  collab?: OfficeCollabHub;
  craftTools?: CraftToolsManager;
  complete?: OfficeTargetedEditCompleter;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}

const openDocumentSchema = z.object({
  fileId: z.string().trim().min(1),
  fileName: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  mimeType: z.string().optional(),
  contentBase64: z.string().optional(),
  snapshot: officeContentSnapshotSchema.optional(),
});

const patchDocumentSchema = z.object({
  snapshot: officeContentSnapshotSchema,
  expectedVersion: z.number().int().min(1).optional(),
  summary: z.string().trim().max(240).optional(),
});

const shareSchema = z.object({
  scopeType: z.enum(OFFICE_SHARE_SCOPES),
  scopeId: z.string().trim().min(1),
  scopeLabel: z.string().trim().min(1).max(160),
  role: z.enum(OFFICE_SHARE_ROLES),
});

const commentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  parentId: z.string().trim().min(1).nullable().optional(),
  anchor: z
    .object({
      type: z.enum(["cell", "range", "block", "selection"]),
      sheetId: z.string().optional(),
      ref: z.string().optional(),
      blockId: z.string().optional(),
      quote: z.string().optional(),
    })
    .nullable()
    .optional(),
});

const targetedEditSchema = z.object({
  selection: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("doc_text"),
      selectedText: z.string().trim().min(1).max(20_000),
    }),
    z.object({
      kind: z.literal("sheet_range"),
      sheetId: z.string().trim().min(1),
      range: z
        .string()
        .trim()
        .regex(
          /^\$?[A-Za-z]{1,4}\$?[1-9][0-9]*(?::\$?[A-Za-z]{1,4}\$?[1-9][0-9]*)?$/,
        ),
      selectedText: z.string().max(20_000).optional(),
    }),
  ]),
  instruction: z.string().trim().max(2000).optional(),
  preset: z.enum(TARGETED_EDIT_PRESETS).optional(),
  locale: z.enum(["pt-BR", "en"]).optional(),
});

function sanitizeOfficeSnapshot(
  snapshot: import("../../../shared/office.js").OfficeContentSnapshot,
): import("../../../shared/office.js").OfficeContentSnapshot {
  if (snapshot.kind !== "docx") return snapshot;
  return { ...snapshot, html: sanitizeOfficeHtml(snapshot.html) };
}

function resolveSheetId(
  snapshot: OfficeDocumentRecord["snapshot"],
  selector: string,
): string {
  if (snapshot.kind !== "xlsx" && snapshot.kind !== "csv") {
    throw new OfficeStoreError(
      404,
      "SHEET_NOT_FOUND",
      "Este documento não tem abas.",
    );
  }
  const byId = snapshot.sheets.find((sheet) => sheet.id === selector);
  if (byId) return byId.id;
  const lower = selector.trim().toLowerCase();
  const byName = snapshot.sheets.find(
    (sheet) => sheet.name.trim().toLowerCase() === lower,
  );
  if (byName) return byName.id;
  throw new OfficeStoreError(
    404,
    "SHEET_NOT_FOUND",
    `Aba "${selector}" não encontrada.`,
  );
}

function toOfficeActor(actor: AppVariables["actor"]): OfficeActorContext {
  const anyActor = actor as {
    id: string;
    name?: string | null;
    email?: string | null;
    projectIds?: string[];
    channelIds?: string[];
  };
  return {
    id: anyActor.id,
    name: anyActor.name?.trim() || anyActor.email?.trim() || "Pessoa",
    kind: "user",
    projectIds: anyActor.projectIds,
    channelIds: anyActor.channelIds,
  };
}

// Base64 expands 25 MB to ~33.3 MB; allow 64 KB extra for the JSON envelope.
const OFFICE_UPLOAD_BODY_LIMIT =
  Math.ceil((MAX_OFFICE_FILE_BYTES * 4) / 3) + 64 * 1024;

export function createOfficeRoutes(deps: OfficeRoutesDeps) {
  const { store, collab, requireUser } = deps;
  const craftTools = deps.craftTools ?? createCraftToolsManager();
  const targetedEdits = new OfficeTargetedEditManager(deps.complete);
  const router = new Hono<{ Variables: AppVariables }>();
  router.use("*", requireUser);

  const officeUploadBodyLimit = bodyLimit({
    maxSize: OFFICE_UPLOAD_BODY_LIMIT,
    onError: (c) =>
      c.json(
        {
          error: `Arquivo excede o limite de ${Math.round(MAX_OFFICE_FILE_BYTES / (1024 * 1024))} MB.`,
          code: "TOO_LARGE",
        },
        413,
      ),
  });

  function handleError(error: unknown) {
    if (error instanceof OfficeStoreError) {
      return {
        status: error.status as 400 | 403 | 404 | 409 | 413 | 503,
        body: {
          error: error.message,
          code: error.code,
          ...(error.conflict ? { conflict: error.conflict } : {}),
        },
      };
    }
    if (error instanceof OfficeConversionError) {
      const status =
        error.code === "TOO_LARGE"
          ? 413
          : error.code === "WRONG_CONTENT_TYPE"
            ? 415
            : error.code === "ENCRYPTED_OR_PROTECTED"
              ? 422
              : 400;
      return {
        status: status as 400 | 413 | 415 | 422,
        body: { error: error.message, code: error.code },
      };
    }
    if (error instanceof CraftToolError) {
      const status =
        error.code === "INPUT_TOO_LARGE" || error.code === "OUTPUT_TOO_LARGE"
          ? 413
          : error.code === "TIMEOUT"
            ? 504
            : 503;
      return {
        status: status as 413 | 503 | 504,
        body: {
          error: "O PDF não está disponível agora",
          code: error.code,
        },
      };
    }
    return null;
  }

  router.post("/open", officeUploadBodyLimit, async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = await c.req.json().catch(() => null);
    const parsed = openDocumentSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Payload inválido." },
        400,
      );
    }

    const kind = detectOfficeFileKind(
      parsed.data.fileName,
      parsed.data.mimeType,
    );
    if (!kind) {
      return c.json(
        { error: "Tipo de arquivo Office não suportado.", code: "UNSUPPORTED" },
        400,
      );
    }

    try {
      const existing = await store.getDocumentByFileId(
        parsed.data.fileId,
        actor,
      );
      if (existing) {
        const full = await store.getDocument(existing.document.id, actor);
        return c.json({ ...full, permission: full.role }, 200);
      }

      const title =
        parsed.data.title ?? parsed.data.fileName.replace(/\.[^.]+$/, "");
      let snapshot = parsed.data.snapshot;
      let sizeBytes = 0;

      if (!snapshot) {
        if (!parsed.data.contentBase64) {
          return c.json(
            {
              error: "Envie contentBase64 ou snapshot para abrir o arquivo.",
              code: "MISSING_CONTENT",
            },
            400,
          );
        }
        const buf = new Uint8Array(
          Buffer.from(parsed.data.contentBase64, "base64"),
        );
        sizeBytes = buf.byteLength;
        snapshot = await importOfficeBuffer(kind, buf, title);
      }
      snapshot = sanitizeOfficeSnapshot(snapshot);

      const created = await store.openOrCreateFromFile({
        fileId: parsed.data.fileId,
        ownerId: actor.id,
        ownerName: actor.name,
        title,
        fileName: parsed.data.fileName,
        kind,
        mimeType: parsed.data.mimeType,
        sizeBytes,
        snapshot,
      });

      const full = await store.getDocument(created.id, actor);
      return c.json({ ...full, permission: full.role }, 201);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const result = await store.getDocument(c.req.param("id"), actor);
      return c.json({
        ...result,
        permission: result.role,
        presence: collab?.getPresence(result.document.id) ?? [],
      });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.patch("/:id", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = await c.req.json().catch(() => null);
    const parsed = patchDocumentSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Payload inválido." },
        400,
      );
    }

    try {
      const saved = await store.saveSnapshot({
        documentId: c.req.param("id"),
        actor,
        snapshot: sanitizeOfficeSnapshot(parsed.data.snapshot),
        expectedVersion: parsed.data.expectedVersion,
        summaryOverride: parsed.data.summary,
      });
      collab?.broadcast(saved.document.id, {
        type: "version_saved",
        documentId: saved.document.id,
        versionNumber: saved.version.versionNumber,
        actorId: actor.id,
        actorName: actor.name,
        actorKind: actor.kind,
        summary: saved.version.summary,
        diff: saved.version.diff,
      });
      return c.json(saved);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id/export", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const formatParam = c.req.query("format");
    const sheetParam = c.req.query("sheet")?.trim() || undefined;
    const targetFormat =
      formatParam === "xlsx" || formatParam === "csv" || formatParam === "docx"
        ? formatParam
        : undefined;

    try {
      const { document } = await store.getDocument(c.req.param("id"), actor);
      const safeName = document.title.replace(/[^\w.\- ]+/g, "_");

      if (formatParam === "pdf") {
        if (document.snapshot.kind === "docx") {
          const docxExport = await exportOfficeSnapshot(
            document.snapshot,
            "docx",
          );
          const pdfBuf = await craftTools.convertDocxToPdf(docxExport.buffer, {
            fileName: document.fileName,
          });
          return new Response(pdfBuf as unknown as BodyInit, {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Disposition": `attachment; filename="${safeName}.pdf"`,
            },
          });
        }
        if (
          document.snapshot.kind === "xlsx" ||
          document.snapshot.kind === "csv"
        ) {
          const xlsxExport = await exportOfficeSnapshot(
            document.snapshot,
            "xlsx",
          );
          let sheetName: string | undefined;
          if (sheetParam) {
            const lower = sheetParam.toLowerCase();
            const matched =
              document.snapshot.sheets.find((s) => s.id === sheetParam) ??
              document.snapshot.sheets.find(
                (s) => s.name.trim().toLowerCase() === lower,
              );
            sheetName = matched?.name;
          }
          const pdfBuf = await craftTools.convertXlsxToPdf(xlsxExport.buffer, {
            fileName: document.fileName,
            sheetName,
          });
          return new Response(pdfBuf as unknown as BodyInit, {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Disposition": `attachment; filename="${safeName}.pdf"`,
            },
          });
        }
        throw new OfficeConversionError(
          "UNSUPPORTED",
          "Exportação para PDF não suportada para este tipo de arquivo.",
        );
      }

      const exported = await exportOfficeSnapshot(
        document.snapshot,
        targetFormat,
        { sheet: sheetParam },
      );
      return new Response(exported.buffer as unknown as BodyInit, {
        status: 200,
        headers: {
          "Content-Type": exported.mimeType,
          "Content-Disposition": `attachment; filename="${safeName}.${exported.extension}"`,
        },
      });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/upload-version", officeUploadBodyLimit, async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = (await c.req.json().catch(() => null)) as {
      contentBase64?: unknown;
      fileName?: unknown;
      mimeType?: unknown;
      summary?: unknown;
    } | null;

    if (typeof body?.contentBase64 !== "string" || !body.contentBase64) {
      return c.json({ error: "Informe contentBase64." }, 400);
    }

    try {
      const { document, role } = await store.getDocument(
        c.req.param("id"),
        actor,
      );
      if (role !== "owner" && role !== "edit") {
        return c.json(
          {
            error: "Sem permissão para editar este arquivo.",
            code: "PERMISSION_DENIED",
          },
          403,
        );
      }
      if (document.kind === "pptx") {
        return c.json(
          {
            error: "Apresentações não aceitam envio de nova versão.",
            code: "UNSUPPORTED",
          },
          400,
        );
      }
      if (typeof body.fileName === "string" && body.fileName.trim()) {
        const uploadedKind = detectOfficeFileKind(
          body.fileName.trim(),
          typeof body.mimeType === "string" ? body.mimeType : undefined,
        );
        if (!uploadedKind || uploadedKind !== document.kind) {
          return c.json(
            {
              error: `O arquivo enviado precisa ser do tipo .${document.kind}.`,
              code: "WRONG_FILE_TYPE",
            },
            400,
          );
        }
      }
      const buf = new Uint8Array(Buffer.from(body.contentBase64, "base64"));
      const snapshot = sanitizeOfficeSnapshot(
        await importOfficeBuffer(document.kind, buf, document.title),
      );
      const saved = await store.saveSnapshot({
        documentId: document.id,
        actor,
        snapshot,
        summaryOverride:
          typeof body.summary === "string" && body.summary.trim()
            ? body.summary.trim()
            : "Nova versão enviada de um arquivo editado fora do Turno",
      });
      collab?.broadcast(saved.document.id, {
        type: "version_saved",
        documentId: saved.document.id,
        versionNumber: saved.version.versionNumber,
        actorId: actor.id,
        actorName: actor.name,
        actorKind: actor.kind,
        summary: saved.version.summary,
        diff: saved.version.diff,
      });
      return c.json(saved, 201);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id/versions", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const versions = await store.listVersions(c.req.param("id"), actor);
      return c.json({ versions });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/versions/:versionNumber/restore", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const versionNumber = Number.parseInt(c.req.param("versionNumber"), 10);
    if (!Number.isInteger(versionNumber) || versionNumber < 1) {
      return c.json({ error: "Versão inválida." }, 400);
    }
    try {
      const restored = await store.restoreVersion({
        documentId: c.req.param("id"),
        versionNumber,
        actor,
      });
      return c.json(restored);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id/shares", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const { document, role } = await store.getDocument(
        c.req.param("id"),
        actor,
      );
      const shares = await store.listShares(c.req.param("id"), actor);
      return c.json({
        shares,
        ownerId: document.ownerId,
        canManage: role === "owner" || role === "edit",
      });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/shares", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = await c.req.json().catch(() => null);
    const parsed = shareSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Payload inválido." },
        400,
      );
    }
    try {
      const share = await store.upsertShare({
        documentId: c.req.param("id"),
        actor,
        ...parsed.data,
      });
      return c.json({ share }, 201);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.delete("/:id/shares/:shareId", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      await store.removeShare({
        documentId: c.req.param("id"),
        shareId: c.req.param("shareId"),
        actor,
      });
      return c.json({ ok: true });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.get("/:id/comments", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const comments = await store.listComments(c.req.param("id"), actor);
      return c.json({ comments });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/comments", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = await c.req.json().catch(() => null);
    const parsed = commentSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Comentário inválido." },
        400,
      );
    }
    try {
      const comment = await store.addComment({
        documentId: c.req.param("id"),
        actor,
        body: parsed.data.body,
        parentId: parsed.data.parentId ?? null,
        anchor: parsed.data.anchor ?? null,
      });
      return c.json({ comment }, 201);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.patch("/:id/comments/:commentId", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = (await c.req.json().catch(() => null)) as {
      resolved?: unknown;
    } | null;
    if (typeof body?.resolved !== "boolean") {
      return c.json({ error: "Informe resolved (boolean)." }, 400);
    }
    try {
      const comment = await store.resolveComment({
        documentId: c.req.param("id"),
        commentId: c.req.param("commentId"),
        actor,
        resolved: body.resolved,
      });
      return c.json({ comment });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/sheets/:sheetId/lock", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const { document } = await store.getDocument(c.req.param("id"), actor);
      const sheetId = resolveSheetId(document.snapshot, c.req.param("sheetId"));
      const res = await store.acquireSheetLock({
        documentId: c.req.param("id"),
        sheetId,
        actor,
      });
      const locks = await store.listSheetLocks(c.req.param("id"), actor);
      collab?.broadcast(c.req.param("id"), {
        type: "sheet_lock",
        documentId: c.req.param("id"),
        locks,
      });
      return c.json(res, res.acquired ? 200 : 423);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.delete("/:id/sheets/:sheetId/lock", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const { document } = await store.getDocument(c.req.param("id"), actor);
      const sheetId = resolveSheetId(document.snapshot, c.req.param("sheetId"));
      await store.releaseSheetLock({
        documentId: c.req.param("id"),
        sheetId,
        actor,
      });
      const locks = await store.listSheetLocks(c.req.param("id"), actor);
      collab?.broadcast(c.req.param("id"), {
        type: "sheet_lock",
        documentId: c.req.param("id"),
        locks,
      });
      return c.json({ ok: true });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/sheets/:sheetId/request-turn", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const { document } = await store.getDocument(c.req.param("id"), actor);
      const sheetId = resolveSheetId(document.snapshot, c.req.param("sheetId"));
      const lock = await store.requestSheetTurn({
        documentId: c.req.param("id"),
        sheetId,
        actor,
      });
      const locks = await store.listSheetLocks(c.req.param("id"), actor);
      collab?.broadcast(c.req.param("id"), {
        type: "sheet_lock",
        documentId: c.req.param("id"),
        locks,
      });
      return c.json({ lock });
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/collab/yjs", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = (await c.req.json().catch(() => null)) as {
      updateBase64?: unknown;
    } | null;
    if (typeof body?.updateBase64 !== "string" || !body.updateBase64) {
      return c.json({ error: "Informe updateBase64." }, 400);
    }
    if (!collab) {
      try {
        await store.saveYjsState({
          documentId: c.req.param("id"),
          actor,
          stateBase64: body.updateBase64,
        });
        return c.json({ ok: true, seq: 1 });
      } catch (error) {
        const mapped = handleError(error);
        if (mapped) return c.json(mapped.body, mapped.status);
        throw error;
      }
    }
    const res = await collab.applyYjsUpdate({
      documentId: c.req.param("id"),
      actor,
      updateBase64: body.updateBase64,
    });
    if (!res.ok) {
      return c.json(
        {
          error: "Não foi possível aplicar atualização colaborativa.",
          code: res.code,
        },
        res.code === "YJS_STATE_TOO_LARGE" ? 413 : 403,
      );
    }
    return c.json(res);
  });

  router.post("/:id/edits", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    const body = await c.req.json().catch(() => null);
    const parsed = targetedEditSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Pedido de edição inválido.",
        },
        400,
      );
    }
    if (!parsed.data.instruction && !parsed.data.preset) {
      return c.json(
        { error: "Informe uma instrução ou escolha uma ação rápida." },
        400,
      );
    }
    try {
      const proposal = await targetedEdits.propose({
        store,
        documentId: c.req.param("id"),
        actor,
        selection: parsed.data.selection,
        instruction: parsed.data.instruction,
        preset: parsed.data.preset,
        locale: parsed.data.locale,
      });
      return c.json(proposal, 201);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/edits/:editId/accept", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const accepted = await targetedEdits.accept({
        store,
        documentId: c.req.param("id"),
        editId: c.req.param("editId"),
        actor,
      });
      collab?.broadcast(accepted.document.id, {
        type: "version_saved",
        documentId: accepted.document.id,
        versionNumber: accepted.version.versionNumber,
        actorId: actor.id,
        actorName: actor.name,
        actorKind: actor.kind,
        summary: accepted.version.summary,
        diff: accepted.version.diff,
      });
      return c.json(accepted);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  router.post("/:id/edits/:editId/discard", async (c) => {
    const actor = toOfficeActor(c.var.actor);
    try {
      const discarded = await targetedEdits.discard({
        store,
        documentId: c.req.param("id"),
        editId: c.req.param("editId"),
        actor,
      });
      return c.json(discarded);
    } catch (error) {
      const mapped = handleError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  return router;
}
