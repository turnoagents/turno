import type {
  FilePreview,
  FilePreviewKind,
} from "@openbot/shared/delivered-file";
import type { OfficeKind } from "@/lib/office/view";
import {
  AUDIO_EXTENSIONS,
  CODE_LANGUAGES,
  DOCUMENT_EXTENSIONS,
  extensionOf,
  HTML_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  PRESENTATION_EXTENSIONS,
  SPREADSHEET_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "@openbot/shared/delivered-file";
import {
  IconFile,
  IconFileCode,
  IconFileMusic,
  IconFileText,
  IconFileTypeCsv,
  IconFileTypeDoc,
  IconFileTypeHtml,
  IconFileTypePdf,
  IconFileTypePpt,
  IconFileTypeSql,
  IconFileTypeTxt,
  IconFileTypeXls,
  IconFileZip,
  IconJson,
  IconMarkdown,
  IconMovie,
  IconPhoto,
} from "@tabler/icons-react";
import type { AppIcon } from "@/lib/icons";

/**
 * A file a Bot delivered, as the browser reads it.
 *
 * THE CONTRACT IS THE SERVER'S (`shared/delivered-file.ts`), imported rather than copied: the screen
 * must never grow its own idea of what a `kind` means, because the panel switches on it and the
 * server is the side that checked the bytes. This file adds only what the screen needs and the
 * contract has no business knowing: the two URLs, how a size is written, and how a kind is drawn.
 */

export type {
  DeliveredFilePart,
  FilePreview,
  FilePreviewKind,
  FilePreviewSheet,
} from "@openbot/shared/delivered-file";

/**
 * The bytes, as a download.
 *
 * BUILT FROM THE CHANNEL AND THE FILE, never from a URL that arrived in a message. The route pairs
 * the two and checks the person's membership on the same statement, so a part naming another
 * conversation's file gets 404 rather than borrowing the transcript it happened to land in.
 */
export function deliveredFileUrl(channelId: string, fileId: string): string {
  return `/api/channels/${encodeURIComponent(channelId)}/files/${encodeURIComponent(fileId)}`;
}

/** What the panel draws, for the same file. */
export function deliveredPreviewUrl(channelId: string, fileId: string): string {
  return `${deliveredFileUrl(channelId, fileId)}/preview`;
}

/**
 * How many rows in a sheet are DATA rows, not the header.
 *
 * The preview's table always draws the first row as `<thead>`, and `FilePreviewSheet.totalRows`
 * counts every row the spreadsheet has, header included. The footer used to compare the body row
 * count with that total, so a sheet showing all its data still said "Showing 2 of 3 rows" because
 * the header was counted as a third data row. The header is not a data row.
 */
export function dataRowCount(totalRows: number): number {
  if (!Number.isFinite(totalRows)) return 0;
  return Math.max(0, totalRows - 1);
}

/**
 * A size as a person reads it: "820 B", "12 KB", "1,4 MB".
 *
 * DECIMAL UNITS, the ones every file manager on the three desktop platforms shows, so the number
 * beside a name matches the one in Finder or Explorer. `Intl.NumberFormat` supplies the decimal
 * comma in pt-BR without this file knowing which language is on.
 */
export function formatFileSize(bytes: number, locale: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (bytes >= 1_000_000_000)
    return `${number.format(bytes / 1_000_000_000)} GB`;
  if (bytes >= 1_000_000) return `${number.format(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${number.format(bytes / 1_000)} KB`;
  return `${Math.round(bytes)} B`;
}

/**
 * What the file is, in the word a person uses for it.
 *
 * NOT THE MIME TYPE. `application/vnd.openxmlformats-officedocument...` is the server's business;
 * "Excel" is what somebody calls the thing they are about to open. The return value is an i18n key,
 * so the translation lives in the catalogue like every other sentence.
 */
export function fileKindLabel(kind: FilePreviewKind, name: string): string {
  switch (kind) {
    case "pdf":
      return "PDF";
    case "image":
      return "Image";
    case "spreadsheet":
      return name.toLowerCase().endsWith(".csv") ? "CSV" : "Excel";
    case "document":
      return "Word";
    case "presentation":
      return "PowerPoint";
    case "markdown":
      return "Markdown";
    case "code":
      return "Text";
    case "html":
      return "HTML";
    case "audio":
      return "Audio";
    case "video":
      return "Video";
    default:
      return extensionLabel(name);
  }
}

/** The extension in capitals, which is the whole type for the files nothing can render. */
function extensionLabel(name: string): string {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  return extension ? extension.toUpperCase().slice(0, 6) : "File";
}

/**
 * The mark on the card and in the panel's header.
 *
 * WHY NOT THE OFFICIAL EXCEL, WORD AND PDF LOGOS: none of them is vendored. Simple Icons removed the
 * Office marks on trademark grounds, and `@lobehub/icons-static-svg` ships the Microsoft flag but
 * not Excel or Word; drawing one from memory is exactly what `shared/marks/README.md` forbids. So
 * the file types are drawn with Tabler's own file glyphs in the colour the format is known by —
 * green for a sheet, blue for a document, red for a PDF — which reads as "this kind of file" rather
 * than as a counterfeit of somebody's logo. Supplying the real artwork is a change in this file plus
 * a row in the marks table.
 */
export function fileKindIcon(kind: FilePreviewKind, name = ""): AppIcon {
  const extension = extensionOf(name);
  switch (kind) {
    case "pdf":
      return IconFileTypePdf;
    case "spreadsheet":
      return extension === "csv" ? IconFileTypeCsv : IconFileTypeXls;
    case "document":
      return IconFileTypeDoc;
    case "presentation":
      return IconFileTypePpt;
    case "image":
      return IconPhoto;
    case "markdown":
      return IconMarkdown;
    case "code":
      return codeIcon(extension);
    case "html":
      return IconFileTypeHtml;
    case "audio":
      return IconFileMusic;
    case "video":
      return IconMovie;
    default:
      return ARCHIVE_EXTENSIONS.has(extension) ? IconFileZip : IconFile;
  }
}

/** Plain text, data and source read differently at a glance, though the panel shows them alike. */
function codeIcon(extension: string): AppIcon {
  if (extension === "txt" || extension === "log") return IconFileTypeTxt;
  if (extension === "csv") return IconFileTypeCsv;
  if (extension === "json") return IconJson;
  if (extension === "sql") return IconFileTypeSql;
  if (extension === "yaml" || extension === "yml" || extension === "toml")
    return IconFileText;
  return IconFileCode;
}

/** Packed files: nothing previews them, but they are not "a file" either. */
const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "7z", "rar"]);

/** The colour of that glyph, as the format is known rather than as the app's palette is. */
export function fileKindTone(kind: FilePreviewKind, name = ""): string {
  switch (kind) {
    case "pdf":
      return "text-red-600 dark:text-red-400";
    case "spreadsheet":
      return "text-emerald-600 dark:text-emerald-400";
    case "document":
      return "text-sky-600 dark:text-sky-400";
    case "presentation":
      return "text-orange-600 dark:text-orange-400";
    case "image":
      return "text-violet-600 dark:text-violet-400";
    case "markdown":
      return "text-slate-600 dark:text-slate-300";
    case "code":
      return "text-amber-600 dark:text-amber-400";
    case "html":
      return "text-orange-600 dark:text-orange-400";
    case "audio":
      return "text-pink-600 dark:text-pink-400";
    case "video":
      return "text-indigo-600 dark:text-indigo-400";
    default:
      return ARCHIVE_EXTENSIONS.has(extensionOf(name))
        ? "text-yellow-700 dark:text-yellow-400"
        : "text-muted-foreground";
  }
}

/** The `kind` a part may name, narrowed from the wire rather than trusted. */
export function isFileKind(value: unknown): value is FilePreviewKind {
  return (
    value === "pdf" ||
    value === "image" ||
    value === "spreadsheet" ||
    value === "document" ||
    value === "presentation" ||
    value === "markdown" ||
    value === "code" ||
    value === "html" ||
    value === "audio" ||
    value === "video" ||
    value === "none"
  );
}

/** A fetched preview, narrowed enough for the panel to switch on it safely. */
export function readPreview(value: unknown): FilePreview | null {
  if (typeof value !== "object" || value === null) return null;
  const preview = value as Partial<FilePreview>;
  if (typeof preview.id !== "string" || !preview.id) return null;
  if (typeof preview.name !== "string") return null;
  if (typeof preview.size !== "number") return null;
  if (!isFileKind(preview.kind)) return null;
  return preview as FilePreview;
}

/**
 * The kind of a file the transcript holds only a name and, sometimes, a stored media type for.
 *
 * The conversation tile is drawn from a sent message's part, and a stored part carries the name
 * and a URL — not the bytes the server vetted. The name is enough for every format this app
 * accepts: the extension is part of what the person picked, and the media type settles a PDF whose
 * name was changed. This is a DISPLAY judgement only; the server's `kindOfStored` is what the file
 * list and the preview use, and the panel reads the server's answer.
 */
export function fileKindOfAttachment(
  name: string,
  mimeType?: string,
): FilePreviewKind {
  const mediaType = mimeType?.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mediaType === "application/pdf") return "pdf";
  const extension = extensionOf(name);
  if (extension === "pdf") return "pdf";
  if (PRESENTATION_EXTENSIONS.has(extension)) return "presentation";
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "spreadsheet";
  if (DOCUMENT_EXTENSIONS.has(extension)) return "document";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (HTML_EXTENSIONS.has(extension)) return "html";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  // A text or source file named as one is text even when the browser gave no media type.
  if (Object.hasOwn(CODE_LANGUAGES, extension)) return "code";
  if (
    mediaType === "text/plain" ||
    mediaType === "application/json" ||
    mediaType.startsWith("text/") ||
    mediaType === "application/javascript" ||
    mediaType === "application/typescript" ||
    mediaType === "application/x-yaml" ||
    mediaType === "application/yaml" ||
    mediaType === "application/sql" ||
    mediaType === "application/toml" ||
    mediaType === "video/mp2t"
  )
    return "code";
  return "none";
}

/**
 * Determine whether a filename maps to an editable/viewable Turno Office document (#359).
 */
export function officeKindOfFilename(name: string): OfficeKind | null {
  const ext = extensionOf(name);
  if (ext === "xlsx" || ext === "xls") return "xlsx";
  if (ext === "csv") return "csv";
  if (ext === "docx" || ext === "doc") return "docx";
  if (ext === "pptx" || ext === "ppt") return "pptx";
  return null;
}

export function isOfficeFile(name: string, kind?: FilePreviewKind): boolean {
  if (officeKindOfFilename(name) !== null) return true;
  return (
    kind === "spreadsheet" || kind === "document" || kind === "presentation"
  );
}
