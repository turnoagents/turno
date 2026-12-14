import { createHash } from "node:crypto";
import {
  classifyAttachment,
  MAX_ATTACHMENTS_PER_MESSAGE,
  maxBytesFor,
  namesNoFormat,
} from "@openbot/shared/attachments";
import type { BoardEventAttachment } from "@openbot/shared/board-stage2";
import {
  isPasswordProtectedPdf,
  sniffMimeType,
} from "../channels/attachment-mime";
import { contentDispositionFilename } from "../channels/attachments";
import { kindOfDelivered } from "../files/kind";

const MAX_FILENAME_BYTES = 255;
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const utf8 = new TextEncoder();

export function isBoardAttachmentUuid(value: string): boolean {
  return UUID_SHAPE.test(value);
}

function withinFilenameLimit(name: string): string {
  if (utf8.encode(name).length <= MAX_FILENAME_BYTES) return name;
  let kept = "";
  let bytes = 0;
  for (const character of name) {
    const size = utf8.encode(character).length;
    if (bytes + size > MAX_FILENAME_BYTES) break;
    bytes += size;
    kept += character;
  }
  return kept;
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(0)}MB`;
}

function describeType(mimeType: string): string {
  return namesNoFormat(mimeType) ? "" : ` (${mimeType})`;
}

export type ValidatedBoardAttachment =
  | {
      ok: true;
      name: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
      libraryKind: string;
    }
  | {
      ok: false;
      status: 413 | 415;
      error: string;
    };

/**
 * Validates an uploaded file for a board comment using the exact same MIME sniffer, PDF password
 * guard, allowed types, and byte limits as conversation attachments (`channels/attachments.ts`).
 */
export function validateBoardAttachmentBytes(input: {
  name: string;
  declaredType: string;
  bytes: Uint8Array;
  objectStore: boolean;
}): ValidatedBoardAttachment {
  const mimeType = sniffMimeType(input.bytes, input.declaredType);
  const kind = classifyAttachment(mimeType);
  const name = withinFilenameLimit(input.name);

  if (kind === "unsupported-image") {
    const error =
      mimeType === "image/svg+xml"
        ? `'${name}' can't be attached. SVG files aren't accepted.`
        : `'${name}' can't be attached. Turno can't read ${mimeType} images.`;
    return { ok: false, status: 415, error };
  }

  if (kind === "unsupported") {
    return {
      ok: false,
      status: 415,
      error: `'${name}' isn't a file type Turno can read${describeType(mimeType)}.`,
    };
  }

  if (kind === "password-protected") {
    return {
      ok: false,
      status: 415,
      error: `'${name}' is protected by a password. Remove the password and attach it again.`,
    };
  }

  if (kind === "pdf" && isPasswordProtectedPdf(input.bytes)) {
    return {
      ok: false,
      status: 415,
      error: `'${name}' is protected by a password. Remove the password and attach it again.`,
    };
  }

  const limit = maxBytesFor(kind, { objectStore: input.objectStore });
  if (limit !== null && input.bytes.byteLength > limit) {
    const noun =
      kind === "image"
        ? "images"
        : kind === "pdf"
          ? "PDFs"
          : kind === "document"
            ? "documents"
            : "files";
    return {
      ok: false,
      status: 413,
      error: `'${name}' is larger than the ${megabytes(limit)} limit for ${noun}.`,
    };
  }

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const libraryKind = kindOfDelivered(name, mimeType, input.bytes);
  return {
    ok: true,
    name,
    mimeType,
    sizeBytes: input.bytes.byteLength,
    sha256,
    libraryKind,
  };
}

function boardAttachmentUrl(itemId: string, attachmentId: string): string {
  return `/api/board/items/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export function toBoardCommentAttachment(input: {
  id: string;
  itemId: string;
  name: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
}): BoardEventAttachment {
  const url = boardAttachmentUrl(input.itemId, input.id);
  return {
    id: input.id,
    name: input.name,
    mimeType: input.mimeType,
    kind: input.kind,
    sizeBytes: input.sizeBytes,
    downloadUrl: url,
    previewUrl: url,
  };
}

export function boardAttachmentHeaders(row: {
  name: string;
  mimeType: string;
}): Record<string, string> {
  const kind = classifyAttachment(row.mimeType);
  return {
    "Content-Type": row.mimeType,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition":
      kind === "image"
        ? "inline"
        : `attachment; ${contentDispositionFilename(row.name)}`,
    "Cache-Control": "private, no-cache",
  };
}

export function parseAttachmentIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("attachmentIds must be an array.");
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string" || !isBoardAttachmentUuid(entry)) {
      throw new Error("Invalid attachment id.");
    }
    if (!seen.has(entry)) {
      seen.add(entry);
      unique.push(entry);
    }
  }
  if (unique.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(
      `You can attach at most ${MAX_ATTACHMENTS_PER_MESSAGE} files to a comment.`,
    );
  }
  return unique;
}
