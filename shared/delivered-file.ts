/**
 * A file a Bot delivers into a conversation, and how the panel should show it.
 *
 * THE SERVER OWNS THIS SHAPE. The screen consumes it, so a change here is a change to the contract
 * between them (`FilePreview` below is the whole of it). A Bot never sends bytes down the text
 * channel: it names a file it holds, the server copies it into the conversation's own attachment
 * storage, and the message carries a `file` part naming the stored row.
 *
 * WHY A KIND AND NOT A MIME TYPE. A browser decides what to do with
 * `application/vnd.openxmlformats-officedocument.wordprocessingml.document` by itself and gets it
 * wrong in the direction that matters — it downloads it — while `text/plain` for a `.md` loses the
 * rendering the person expects. The kind is the server's judgement after checking the bytes, and
 * the panel switches on it.
 */

/** The largest file a Bot may deliver in one message. */
export const MAX_SHARED_FILE_BYTES = 50 * 1024 * 1024;

/** How much text the preview carries for a code or markdown file, in characters. */
export const MAX_PREVIEW_TEXT_CHARS = 512 * 1024;

/** How many rows of each sheet a spreadsheet preview carries. */
export const MAX_PREVIEW_ROWS = 1000;

/** How many columns of a sheet are carried, so one wide sheet cannot fill the response. */
export const MAX_PREVIEW_COLUMNS = 100;

/**
 * Which of the files that can be delivered arrive as bytes that a preview can be built from.
 * Everything else is a card with a name, a size and a download.
 */
export type FilePreviewKind =
  | "pdf"
  | "image"
  | "spreadsheet"
  | "document"
  | "presentation"
  | "markdown"
  | "code"
  | "html"
  | "audio"
  | "video"
  | "none";

/** One sheet of a spreadsheet, already cut to {@link MAX_PREVIEW_ROWS}. */
export type FilePreviewSheet = {
  name: string;
  rows: string[][];
  /** How many rows the sheet really has, so the panel can say "showing 1.000 of N". */
  totalRows: number;
};

/**
 * What `GET /api/channels/:channelId/files/:fileId/preview` answers.
 *
 * One field per kind rather than a union, because the panel reads them in the same component: a
 * union would force the client to narrow by `kind` before it could read anything, and the kinds are
 * additive (a `document` could grow a `text` fallback without breaking a reader).
 */
export type FilePreview = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: FilePreviewKind;
  /** `code` only: the language for the highlighter, from the extension. */
  language?: string;
  /** `code` and `markdown`: the text, cut to {@link MAX_PREVIEW_TEXT_CHARS}. */
  text?: string;
  /** True when {@link text} is not the whole file. */
  truncated?: boolean;
  /** `spreadsheet` only. */
  sheets?: FilePreviewSheet[];
  /** `document` only: mammoth's HTML, already sanitized on the server. */
  html?: string;
};

/**
 * The part a stored assistant message carries for a delivered file.
 *
 * `id` names the attachment row, so the panel fetches the preview by the same id every other
 * attachment uses. `kind` is carried on the message rather than derived in the browser because a
 * transcript draws before it has fetched every file, and a card that changes shape once the preview
 * lands is worse than one that was told up front.
 */
export type DeliveredFilePart = {
  type: "file";
  fileId: string;
  name: string;
  size: number;
  mimeType: string;
  kind: FilePreviewKind;
};

/** Extensions that are text and get syntax highlighting, mapped to the highlighter's name. */
export const CODE_LANGUAGES: Readonly<Record<string, string>> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  tsx: "tsx",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  html: "html",
  css: "css",
  scss: "scss",
  dockerfile: "dockerfile",
  ini: "ini",
  conf: "ini",
  txt: "text",
  log: "text",
  csv: "text",
  diff: "diff",
  patch: "diff",
};

/** Extensions the panel shows as a rendered document rather than as source. */
export const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mdx"]);

/** Extensions shown in the sandboxed HTML frame. */
export const HTML_EXTENSIONS = new Set(["html", "htm"]);

export const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "avif",
]);

export const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "m4a",
  "aac",
  "ogg",
  "oga",
  "flac",
]);

export const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);

export const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "xls", "csv"]);

export const DOCUMENT_EXTENSIONS = new Set(["docx", "doc"]);

export const PRESENTATION_EXTENSIONS = new Set(["pptx", "ppt"]);

/** The lower-case extension of a name, without the dot, or "" when it has none. */
export function extensionOf(name: string): string {
  const last = name.split("/").at(-1) ?? name;
  const dot = last.lastIndexOf(".");
  if (dot <= 0 || dot === last.length - 1) return "";
  return last.slice(dot + 1).toLowerCase();
}
