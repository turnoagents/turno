/**
 * A file the person opens from the work block (#664).
 *
 * The `path` is the one the host tool was given: absolute or relative to the grant. `grantId` is
 * the folder the server resolved it to; the preview route checks it again before reading. `mode`
 * carries what the block already knows — a read with its range, an edit with the two texts, or a
 * created file with its content — so the panel can show the right body while the live read answers
 * whether the file is still there.
 */
export type HostFileMode = "read" | "edit" | "write";

export type HostFileTarget = {
  botId: string;
  grantId: string;
  path: string;
  /** The path relative to the grant, when the block could resolve it. */
  relativePath?: string;
  mode: HostFileMode;
  startLine?: number;
  lineCount?: number;
  oldText?: string;
  newText?: string;
  content?: string;
};

/**
 * What `POST /api/host-access/preview` answers.
 *
 * `ok` carries the text with the desktop's header already stripped, and the range/total when the
 * read named one. `not_found` is a file the desktop no longer has; `not_granted` is a path outside
 * the live grant (or a suspended folder); `unavailable` is a desktop that is not connected.
 */
export type HostFilePreviewResponse =
  | {
      status: "ok";
      text: string;
      grantId?: string;
      relativePath?: string;
      startLine?: number;
      endLine?: number;
      totalLines?: number;
      bytes?: number;
      truncated?: boolean;
    }
  | { status: "not_found"; error?: string }
  | { status: "not_granted"; error?: string }
  | { status: "unavailable"; error?: string }
  | { status: "binary"; error?: string };

/** The last path segment, as the block shows it. */
export function hostFileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
