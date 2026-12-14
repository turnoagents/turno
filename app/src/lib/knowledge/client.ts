import i18n from "@/i18n";
import type { FilePreview } from "@openbot/shared/delivered-file";
import type {
  KnowledgeAgentBases,
  KnowledgeBase,
  KnowledgeBaseList,
  KnowledgeBaseResponse,
  KnowledgeDocument,
  KnowledgeDocumentPage,
  KnowledgeDocumentPageInput,
  KnowledgeDocumentResponse,
  KnowledgeDriveImportResult,
  KnowledgeDrivePreview,
  KnowledgeDriveRequest,
  KnowledgeReindexResponse,
  KnowledgeScope,
  KnowledgeUploadResponse,
} from "./types";
import { KNOWLEDGE_DOCUMENT_STATUSES } from "./types";

/**
 * The transport for the Knowledge screen.
 *
 * The server's refusals are `{error:{code,message}}`, not the flat `{error:string}` the general
 * client reads. The code is kept because the screen has a sentence for each one; the message is
 * the server's own and only the last resort.
 */

const BASES = "/api/knowledge/bases";
const DOCUMENTS = "/api/knowledge/documents";
const AGENTS = "/api/knowledge/agents";

export class KnowledgeError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "KnowledgeError";
    this.status = status;
    this.code = code;
  }
}

type ErrorPayload = { error?: { code?: unknown; message?: unknown } };

/**
 * The one error every Knowledge refusal becomes. A 413 and a 415 have no useful body on some
 * proxies, so they get the contract's own sentences; any other status without a body gets the
 * generic one. The screen maps the code, not this message, for the document errors.
 */
export function knowledgeError(status: number, body: unknown): KnowledgeError {
  if (body && typeof body === "object") {
    const error = (body as ErrorPayload).error;
    if (error && typeof error === "object") {
      const code =
        typeof error.code === "string" ? error.code : "request_failed";
      const message =
        typeof error.message === "string" && error.message.trim()
          ? error.message
          : undefined;
      if (message) return new KnowledgeError(status, code, message);
      return new KnowledgeError(status, code, code);
    }
    if (typeof (body as { error?: unknown }).error === "string") {
      const message = (body as { error: string }).error.trim();
      if (message) {
        return new KnowledgeError(status, "request_failed", message);
      }
    }
  }

  if (status === 413) {
    return new KnowledgeError(
      status,
      "knowledge.file_too_large",
      i18n.t("That file is over the 20 MB limit."),
    );
  }
  if (status === 415) {
    return new KnowledgeError(
      status,
      "document_unsupported",
      i18n.t(
        "That file type isn't accepted. Use PDF, DOCX, XLSX, CSV, TXT or MD.",
      ),
    );
  }
  return new KnowledgeError(
    status,
    "request_failed",
    i18n.t("The Knowledge request failed."),
  );
}

/** A network refusal is a value too; an abort stays an abort so React Query can cancel quietly. */
function networkError(error: unknown): unknown {
  if (error instanceof DOMException && error.name === "AbortError") {
    return error;
  }
  return new KnowledgeError(
    0,
    "network",
    i18n.t("Couldn't reach the server. Try again."),
  );
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
};

async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T | undefined> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method,
      credentials: "include",
      headers:
        options.body === undefined
          ? undefined
          : { "content-type": "application/json" },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    throw networkError(error);
  }

  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw knowledgeError(response.status, body);
  return body as T | undefined;
}

const idPath = (id: string) => encodeURIComponent(id);

export async function fetchKnowledgeBases(
  signal?: AbortSignal,
): Promise<KnowledgeBase[]> {
  const body = await request<KnowledgeBaseList>(BASES, { signal });
  return body?.bases ?? [];
}

export async function fetchKnowledgeBase(
  baseId: string,
  signal?: AbortSignal,
): Promise<KnowledgeBase> {
  const body = await request<KnowledgeBaseResponse>(
    `${BASES}/${idPath(baseId)}`,
    { signal },
  );
  if (!body?.base) {
    throw new KnowledgeError(
      200,
      "malformed",
      i18n.t("The Knowledge request failed."),
    );
  }
  return body.base;
}

export type CreateKnowledgeBaseInput = {
  name: string;
  scope: KnowledgeScope;
  description?: string;
};

export async function createKnowledgeBase(
  input: CreateKnowledgeBaseInput,
): Promise<KnowledgeBase> {
  const body = await request<KnowledgeBaseResponse>(BASES, {
    method: "POST",
    body: input,
  });
  if (!body?.base) {
    throw new KnowledgeError(
      201,
      "malformed",
      i18n.t("The Knowledge request failed."),
    );
  }
  return body.base;
}

export type RenameKnowledgeBaseInput = {
  name?: string;
  description?: string;
};

export async function renameKnowledgeBase(
  baseId: string,
  input: RenameKnowledgeBaseInput,
): Promise<KnowledgeBase> {
  const body = await request<KnowledgeBaseResponse>(
    `${BASES}/${idPath(baseId)}`,
    { method: "PATCH", body: input },
  );
  if (!body?.base) {
    throw new KnowledgeError(
      200,
      "malformed",
      i18n.t("The Knowledge request failed."),
    );
  }
  return body.base;
}

export async function deleteKnowledgeBase(baseId: string): Promise<void> {
  await request(`${BASES}/${idPath(baseId)}`, { method: "DELETE" });
}

export async function fetchKnowledgeDocumentPage(
  baseId: string,
  page: KnowledgeDocumentPageInput = {},
  signal?: AbortSignal,
): Promise<KnowledgeDocumentPage> {
  const params = new URLSearchParams();
  if (page.cursor) params.set("cursor", page.cursor);
  if (page.status) params.set("status", page.status);
  if (page.limit !== undefined) params.set("limit", String(page.limit));
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  const body = await request<KnowledgeDocumentPage>(
    `${BASES}/${idPath(baseId)}/documents${suffix}`,
    { signal },
  );
  return {
    documents: body?.documents ?? [],
    nextCursor: body?.nextCursor ?? null,
  };
}

/**
 * One document's preview: what the server can draw from the stored bytes.
 *
 * `null` when the server has no preview for it — a file kind nothing renders — so the screen can say
 * "download it to see it" instead of showing an empty frame.
 */
export async function fetchKnowledgeDocumentPreview(
  baseId: string,
  documentId: string,
): Promise<FilePreview | null> {
  const body = await request<FilePreview>(
    `${BASES}/${idPath(baseId)}/documents/${idPath(documentId)}/preview`,
  );
  return body ?? null;
}

export async function fetchKnowledgeDocument(
  documentId: string,
  signal?: AbortSignal,
): Promise<KnowledgeDocumentResponse> {
  const body = await request<KnowledgeDocumentResponse>(
    `${DOCUMENTS}/${idPath(documentId)}`,
    { signal },
  );
  if (!body?.document) {
    throw new KnowledgeError(
      200,
      "malformed",
      i18n.t("The Knowledge request failed."),
    );
  }
  return { document: body.document, chunks: body.chunks ?? 0 };
}

export async function deleteKnowledgeDocument(
  documentId: string,
): Promise<void> {
  await request(`${DOCUMENTS}/${idPath(documentId)}`, { method: "DELETE" });
}

/** The queue picks the document up again; the screen refetches its row and the counts. */
export async function reprocessKnowledgeDocument(
  documentId: string,
): Promise<KnowledgeDocument | null> {
  const body = await request<{ document: KnowledgeDocument | null }>(
    `${DOCUMENTS}/${idPath(documentId)}/reprocess`,
    { method: "POST" },
  );
  return body?.document ?? null;
}

export async function addDriveToKnowledgeBase(
  baseId: string,
  drive: KnowledgeDriveRequest,
): Promise<KnowledgeDriveImportResult> {
  const body = await request<KnowledgeDriveImportResult>(
    `${BASES}/${idPath(baseId)}/drive`,
    { method: "POST", body: drive },
  );
  return (
    body ?? {
      imported: 0,
      duplicates: 0,
      skipped: [],
      truncated: false,
    }
  );
}

/**
 * What a folder would bring in, before anything is imported. The route is Vértice's newest; a
 * deployment that does not have it yet answers 404/405, which the sheet treats as "no preview".
 */
export async function previewKnowledgeDrive(
  baseId: string,
  folderId: string,
  signal?: AbortSignal,
): Promise<KnowledgeDrivePreview> {
  const body = await request<KnowledgeDrivePreview>(
    `${BASES}/${idPath(baseId)}/drive/preview`,
    { method: "POST", body: { folderId }, signal },
  );
  return body ?? { files: [], bytes: 0, truncated: false };
}

export async function reindexKnowledgeBase(
  baseId: string,
  input?: { provider: string; model: string },
): Promise<number> {
  const body = await request<KnowledgeReindexResponse>(
    `${BASES}/${idPath(baseId)}/reindex`,
    { method: "POST", ...(input ? { body: input } : {}) },
  );
  return body?.queued ?? 0;
}

export async function fetchAgentKnowledgeBases(
  agentId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const body = await request<KnowledgeAgentBases>(
    `${AGENTS}/${idPath(agentId)}/bases`,
    { signal },
  );
  return body?.baseIds ?? [];
}

/** A company-base grant; only an administrator reaches it on the server. */
export async function setAgentKnowledgeBases(
  agentId: string,
  baseIds: string[],
): Promise<string[]> {
  const body = await request<KnowledgeAgentBases>(
    `${AGENTS}/${idPath(agentId)}/bases`,
    { method: "PUT", body: { baseIds } },
  );
  return body?.baseIds ?? [];
}

/** How far along an upload is, from 0 to 1. */
export type KnowledgeUploadProgress = (fraction: number) => void;

export type KnowledgeUploadOptions = {
  onProgress?: KnowledgeUploadProgress;
  /** Cancels the request; the promise rejects with code `aborted`. */
  signal?: AbortSignal;
};

function parseXhrBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isDocument(value: unknown): value is KnowledgeDocument {
  if (!value || typeof value !== "object") return false;
  const { id, baseId, status } = value as {
    id?: unknown;
    baseId?: unknown;
    status?: unknown;
  };
  return (
    typeof id === "string" &&
    id.length > 0 &&
    typeof baseId === "string" &&
    typeof status === "string" &&
    (KNOWLEDGE_DOCUMENT_STATUSES as readonly string[]).includes(status)
  );
}

/**
 * Sends one file as `multipart/form-data`.
 *
 * `XMLHttpRequest` rather than `fetch` because the screen has to show upload progress, and the
 * composer's `fetch` path cannot. The same error envelope is read, and a 413/415 without a body
 * still becomes the sentence in `pt-BR.json`. The file is the `file` field, the one the server reads.
 */
export function uploadKnowledgeDocument(
  baseId: string,
  file: File,
  options: KnowledgeUploadOptions = {},
): Promise<KnowledgeDocument> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);

    xhr.open("POST", `${BASES}/${idPath(baseId)}/documents`);
    xhr.withCredentials = true;
    if (xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          options.onProgress?.(event.loaded / event.total);
        }
      };
    }
    xhr.onload = () => {
      cleanup();
      const body = parseXhrBody(xhr.responseText);
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(knowledgeError(xhr.status, body));
        return;
      }
      const document = (body as KnowledgeUploadResponse | undefined)?.document;
      if (!isDocument(document)) {
        reject(
          new KnowledgeError(
            xhr.status,
            "malformed",
            i18n.t("The upload finished without a document. Try again."),
          ),
        );
        return;
      }
      resolve(document);
    };
    xhr.onerror = () => {
      cleanup();
      reject(
        new KnowledgeError(
          0,
          "network",
          i18n.t("Couldn't reach the server. Try again."),
        ),
      );
    };
    xhr.onabort = () => {
      cleanup();
      reject(new KnowledgeError(0, "aborted", i18n.t("Upload cancelled.")));
    };

    if (options.signal?.aborted) {
      xhr.abort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}
