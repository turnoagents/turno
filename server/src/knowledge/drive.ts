import { createHash, randomUUID } from "node:crypto";
import {
  type Connection,
  DriveFileTooLargeError,
  downloadForKnowledge,
  listFolderForKnowledge,
} from "../plugins/google-drive-rest";
import {
  MAX_BASE_BYTES,
  MAX_DOCUMENTS_PER_BASE,
  MAX_FOLDER_FILES,
  MAX_UPLOAD_BYTES,
} from "./config";
import { sniffDocument } from "./sniff";
import type { KnowledgeStorage } from "./storage";
import type { KnowledgeStore } from "./store";
import { KnowledgeError } from "./types";

const DRIVE_URL = "https://www.googleapis.com/drive/v3";
/** One request's budget; the same folder can be imported again and the existing files skipped. */
const FILES_PER_REQUEST = 50;

export type DriveImportResult = {
  imported: number;
  duplicates: number;
  skipped: Array<{ name: string; reason: string }>;
  truncated: boolean;
};

export type DrivePreviewFile = {
  id: string;
  name: string;
  mimeType: string;
  webViewLink: string | null;
  sizeBytes: number | null;
  kind: "folder" | "file";
  /** Whether the importer knows how to read this type; folders are never supported files. */
  supported: boolean;
};

export type DrivePreviewResult = {
  files: DrivePreviewFile[];
  /** Sum of the known sizes; Google editor files have no size until exported. */
  bytes: number;
  truncated: boolean;
};

const SUPPORTED_MIME = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "text/plain",
  "text/markdown",
]);

const GOOGLE_DOCS = new Set([
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.spreadsheet",
  "application/vnd.google-apps.presentation",
]);

function supportedDriveFile(mimeType: string, name: string): boolean {
  if (SUPPORTED_MIME.has(mimeType) || GOOGLE_DOCS.has(mimeType)) return true;
  return /\.(pdf|docx|xlsx|csv|txt|md)$/i.test(name);
}

export function createDriveKnowledgeImport(deps: {
  store: KnowledgeStore;
  storage: KnowledgeStorage;
  queue: {
    offer: (input: {
      kind: string;
      key: string;
      payload: Record<string, unknown>;
    }) => Promise<"queued" | "already" | "refused">;
    cancel: (input: { kind: string; key: string }) => Promise<boolean>;
  };
  ingestKind: string;
  /** The person's own Drive token, or null when they have not connected it. */
  tokenFor: (userId: string) => Promise<string | null>;
}) {
  async function roomFor(baseId: string): Promise<{
    ok: boolean;
    reason?: string;
  }> {
    const current = await deps.store.documentsInBase(baseId);
    if (current.count >= MAX_DOCUMENTS_PER_BASE) {
      return { ok: false, reason: "base_full" };
    }
    if (current.bytes >= MAX_BASE_BYTES) {
      return { ok: false, reason: "base_too_large" };
    }
    return { ok: true };
  }

  async function importOne(input: {
    baseId: string;
    actorId: string;
    file: { id: string; name: string; webViewLink: string | null };
    connection: Connection;
    result: DriveImportResult;
  }): Promise<void> {
    const { baseId, actorId, file, connection, result } = input;
    const room = await roomFor(baseId);
    if (!room.ok) {
      result.skipped.push({ name: file.name, reason: room.reason ?? "limit" });
      result.truncated = true;
      return;
    }

    const existing = await deps.store.findDriveDocument(baseId, file.id);
    if (
      existing &&
      existing.status !== "ready" &&
      existing.status !== "failed"
    ) {
      result.duplicates += 1;
      return;
    }
    let download: Awaited<ReturnType<typeof downloadForKnowledge>>;
    try {
      download = await downloadForKnowledge(
        connection,
        file.id,
        MAX_UPLOAD_BYTES,
      );
    } catch (error) {
      if (error instanceof DriveFileTooLargeError) {
        result.skipped.push({ name: file.name, reason: "too_large" });
        return;
      }
      throw new KnowledgeError(
        "drive_download_failed",
        502,
        "The file could not be read from Google Drive.",
      );
    }

    let sniffed: ReturnType<typeof sniffDocument>;
    try {
      const sniffName =
        download.mimeType === "text/csv" &&
        !download.name.toLowerCase().endsWith(".csv")
          ? `${download.name}.csv`
          : download.name;
      sniffed = sniffDocument(download.bytes, sniffName);
    } catch (error) {
      if (error instanceof KnowledgeError) {
        result.skipped.push({ name: file.name, reason: error.code });
        return;
      }
      throw error;
    }

    const sha256 = createHash("sha256").update(download.bytes).digest("hex");
    if (existing && existing.sha256 === sha256 && existing.status === "ready") {
      result.duplicates += 1;
      return;
    }

    const documentId = existing?.id ?? randomUUID();
    const storagePath = `${baseId}/${documentId}`;
    await deps.storage.write(storagePath, download.bytes);

    try {
      if (existing) {
        await deps.queue
          .cancel({ kind: deps.ingestKind, key: existing.id })
          .catch(() => false);
        await deps.store.deleteChunks(existing.id);
        await deps.store.updateDocument(existing.id, {
          title: download.name,
          mimeType: sniffed.mimeType,
          sizeBytes: download.bytes.byteLength,
          sha256,
          storagePath,
          sourceUrl: download.webViewLink,
          status: "queued",
          errorCode: null,
          errorMessage: null,
          pageCount: null,
        });
      } else {
        await deps.store.createDocument({
          id: documentId,
          baseId,
          sourceType: "google_drive",
          sourceRef: file.id,
          sourceUrl: download.webViewLink,
          title: download.name,
          mimeType: sniffed.mimeType,
          sizeBytes: download.bytes.byteLength,
          sha256,
          storagePath,
          createdBy: actorId,
        });
      }
      await deps.queue.offer({
        kind: deps.ingestKind,
        key: documentId,
        payload: { documentId },
      });
    } catch (error) {
      await deps.store
        .updateDocument(documentId, {
          status: "failed",
          errorCode: "ingest_failed",
          errorMessage: "The document could not be queued.",
        })
        .catch(() => undefined);
      await deps.storage.remove(storagePath).catch(() => undefined);
      throw error;
    }
    result.imported += 1;
  }

  async function importFiles(input: {
    baseId: string;
    actorId: string;
    files: Array<{ id: string; name: string; webViewLink: string | null }>;
  }): Promise<DriveImportResult> {
    const token = await deps.tokenFor(input.actorId);
    if (!token) {
      throw new KnowledgeError(
        "drive_not_connected",
        409,
        "Connect Google Drive before importing a folder.",
      );
    }
    const connection: Connection = { url: DRIVE_URL, token };
    const result: DriveImportResult = {
      imported: 0,
      duplicates: 0,
      skipped: [],
      truncated: false,
    };
    for (const file of input.files.slice(0, FILES_PER_REQUEST)) {
      await importOne({
        baseId: input.baseId,
        actorId: input.actorId,
        file,
        connection,
        result,
      });
    }
    if (input.files.length > FILES_PER_REQUEST) result.truncated = true;
    return result;
  }

  async function walkFolder(
    connection: Connection,
    folderId: string,
  ): Promise<{ entries: DrivePreviewFile[]; truncated: boolean }> {
    const entries: DrivePreviewFile[] = [];
    let truncated = false;
    const walk = async (id: string, depth: number) => {
      if (depth > 5 || entries.length >= MAX_FOLDER_FILES) {
        truncated = true;
        return;
      }
      const children = await listFolderForKnowledge(
        connection,
        id,
        MAX_FOLDER_FILES,
      ).catch(() => {
        throw new KnowledgeError(
          "drive_list_failed",
          502,
          "The Drive folder could not be read.",
        );
      });
      for (const child of children) {
        if (entries.length >= MAX_FOLDER_FILES) {
          truncated = true;
          return;
        }
        if (!child.id || !child.name) continue;
        const mimeType = child.mimeType ?? "application/octet-stream";
        const folder = mimeType === "application/vnd.google-apps.folder";
        const declared = Number(child.size ?? "");
        entries.push({
          id: child.id,
          name: child.name,
          mimeType,
          webViewLink: child.webViewLink ?? null,
          sizeBytes: Number.isFinite(declared) ? declared : null,
          kind: folder ? "folder" : "file",
          supported: folder ? false : supportedDriveFile(mimeType, child.name),
        });
        if (folder) await walk(child.id, depth + 1);
      }
    };
    await walk(folderId, 0);
    return { entries, truncated };
  }

  return {
    /**
     * The folder as a person will see it before importing: names, types, known sizes, folders to
     * navigate into, and whether the importer can read each file. Read-only and no provider call
     * beyond Drive's own listing; nothing is downloaded, queued or charged.
     */
    async previewFolder(input: {
      baseId: string;
      actorId: string;
      folderId: string;
    }): Promise<DrivePreviewResult> {
      const token = await deps.tokenFor(input.actorId);
      if (!token) {
        throw new KnowledgeError(
          "drive_not_connected",
          409,
          "Connect Google Drive before browsing a folder.",
        );
      }
      const connection: Connection = { url: DRIVE_URL, token };
      const { entries, truncated } = await walkFolder(
        connection,
        input.folderId,
      );
      const bytes = entries.reduce(
        (sum, file) =>
          file.kind === "file" && file.sizeBytes !== null
            ? sum + file.sizeBytes
            : sum,
        0,
      );
      return { files: entries, bytes, truncated };
    },

    async importFolder(input: {
      baseId: string;
      actorId: string;
      folderId: string;
    }): Promise<DriveImportResult> {
      const token = await deps.tokenFor(input.actorId);
      if (!token) {
        throw new KnowledgeError(
          "drive_not_connected",
          409,
          "Connect Google Drive before importing a folder.",
        );
      }
      const connection: Connection = { url: DRIVE_URL, token };
      const { entries, truncated } = await walkFolder(
        connection,
        input.folderId,
      );
      const files = entries
        .filter((entry) => entry.kind === "file")
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          webViewLink: entry.webViewLink,
        }));

      /*
       * A second import of the same folder must make progress. Already-ready files are dropped
       * before the 50-file download budget, so the next call reaches the ones after them. A changed
       * Drive file is refreshed by importing its id explicitly; the folder walk does not download
       * every file again just to compare hashes.
       */
      const fresh: typeof files = [];
      for (const file of files) {
        const existing = await deps.store.findDriveDocument(
          input.baseId,
          file.id,
        );
        if (existing?.status === "ready") continue;
        fresh.push(file);
      }
      const result = await importFiles({
        baseId: input.baseId,
        actorId: input.actorId,
        files: fresh,
      });
      if (truncated || fresh.length > FILES_PER_REQUEST)
        result.truncated = true;
      return result;
    },
    importFiles,
  };
}

export type DriveKnowledgeImport = ReturnType<
  typeof createDriveKnowledgeImport
>;
