import { isAbsolute, join } from "node:path";
import { MAX_SHARED_FILE_BYTES } from "@openbot/shared/delivered-file";
import type { ComputerSeat } from "../computer/computer-key";
import { readBoundedDownload } from "../computer/download";
import {
  isRefusedPath,
  readSharedFile,
  type SharedFile,
  SharedFileRefused,
} from "./path-safety";

/**
 * Where a run may share a file from, and the one rule both doors use (#494).
 *
 * The folders are the Bot's own profile `work` and media caches; a computer file is read through
 * the seat's workspace API, never by mounting the deployment's workspace in the server. The model
 * names a path, never a seat: the seat comes from the run (`seatFor(botId, actorId)`).
 *
 * THE REAL GUARANTEE is the seat folder. On a shared computer the seat is `person~bot`, so two
 * people using one Bot cannot read each other; two Bots on the same seat can, because the folder is
 * theirs together. Where the computer keeps one workspace for the whole installation (the Mac's
 * embedded computer), the seat is that workspace and there is no per-Bot isolation to promise.
 */
export type ShareComputer = {
  seat: ComputerSeat;
  /** The computer's workspace root as the model sees it (`/workspace` in the image). */
  workspace: string;
  share: (
    path: string,
    maxBytes: number,
    signal?: AbortSignal,
  ) => Promise<{
    name: string;
    bytes: Uint8Array;
    /** The real path the computer opened, relative to its root; null when it did not say. */
    workspacePath: string | null;
  }>;
};

export type ShareSource = {
  roots: readonly string[];
  profileRoots?: readonly string[];
  computer?: ShareComputer;
};

/** The one sentence a run with no folder gets: actionable, never the home. */
export const NO_SHARE_FOLDER =
  "This run has no folder to share from. Open Turno from its app and try again.";

/**
 * Said for a name that is private wherever it lives. Deliberately blind to which name: the tool's
 * caller already knows the path it asked for, and a sentence that repeats it here adds nothing.
 */
const PRIVATE_FILE = "That file is kept private and cannot be shared.";

/** The computer's directory name for a seat: `person~bot` on a shared computer, `bot` otherwise. */
export function seatDirectoryId(seat: ComputerSeat): string {
  return seat.key.kind === "person"
    ? `${seat.key.personId}~${seat.botId}`
    : seat.botId;
}

/**
 * The path the computer API should receive, or null when this absolute path is not the computer's.
 *
 * Relative paths are the computer's, by definition: the Bot's shell starts in its seat. An absolute
 * `/workspace/...` is accepted too, because that is what a model sees in `pwd`; the seat prefix is
 * removed when the computer separates seats, so `/workspace/computers/<seat>/file` and a relative
 * `file` name the same file.
 */
export function computerPathFor(
  requested: string,
  computer: ShareComputer,
): string | null {
  const path = requested.trim();
  if (!path) return null;
  if (!isAbsolute(path)) return path.replace(/^\.\//, "");
  const root = computer.workspace.replace(/\/+$/, "");
  if (path === root || !path.startsWith(`${root}/`)) return null;
  let relative = path.slice(root.length + 1);
  const seat = `computers/${seatDirectoryId(computer.seat)}`;
  if (relative === seat) return null;
  if (relative.startsWith(`${seat}/`))
    relative = relative.slice(seat.length + 1);
  return relative;
}

/**
 * The computer source for a run, with the 50MB ceiling applied before the bytes are read.
 *
 * `download.bytes` is the size the computer reported — from `x-openbot-file-bytes`, or from
 * `Content-Length` when the runtime kept it — or -1 when it reported none, which happens when Bun
 * streams the body chunked (#546). The size is checked before reading when it is known; when it is
 * not, `readBoundedDownload` counts as it goes and stops at the ceiling, so the file is never held
 * whole without a bound. The computer enforces its own ceiling too.
 */
export function computerShareFor(
  gateway: {
    shareFile: (
      seat: ComputerSeat,
      actor: { id: string },
      input: { path: string; maxBytes: number },
      signal?: AbortSignal,
    ) => Promise<{
      body: ReadableStream<Uint8Array>;
      bytes: number;
      name: string;
      workspacePath: string | null;
    }>;
  },
  seat: ComputerSeat,
  actorId: string,
  workspace: string,
): ShareComputer {
  return {
    seat,
    workspace,
    async share(path, maxBytes, signal) {
      let download: Awaited<ReturnType<typeof gateway.shareFile>>;
      try {
        download = await gateway.shareFile(
          seat,
          { id: actorId },
          { path, maxBytes },
          signal,
        );
      } catch (error) {
        if (error instanceof SharedFileRefused) throw error;
        throw new SharedFileRefused(
          error instanceof Error
            ? error.message
            : "The file could not be read from your computer.",
        );
      }
      /*
       * THE COMPUTER MUST NAME THE FILE IT OPENED, AND THE SERVER JUDGES THAT NAME. A direct `.env`
       * was already refused above; this catches the name that looked innocent and resolved to a
       * secret — `foto.png` pointing at `.env` — and the old computer that sends no name at all.
       * The body is cancelled before a byte is read.
       */
      if (download.workspacePath === null) {
        await download.body.cancel().catch(() => undefined);
        throw new SharedFileRefused(
          "The computer did not say which file it opened, so it cannot be shared.",
        );
      }
      if (isRefusedPath(download.workspacePath) || isRefusedPath(path)) {
        await download.body.cancel().catch(() => undefined);
        throw new SharedFileRefused(PRIVATE_FILE);
      }
      let bytes: Uint8Array;
      try {
        bytes = await readBoundedDownload({
          body: download.body,
          bytes: download.bytes,
          limit: maxBytes,
          name: download.name,
        });
      } catch (error) {
        throw new SharedFileRefused(
          error instanceof Error
            ? error.message
            : `'${download.name}' could not be read from your computer.`,
        );
      }
      return {
        name: download.name,
        bytes,
        workspacePath: download.workspacePath,
      };
    },
  };
}

/**
 * Read a file for delivery: the profile roots first, then the computer seat.
 *
 * The choice is the path's, not the model's: a relative path or one under the computer workspace is
 * the computer's; an absolute server path is the profile's. A path that is neither is refused by
 * the profile reader's folder rule; it never falls back to a home directory.
 */
export async function readShareFile(
  source: ShareSource,
  requested: string,
  maxBytes = MAX_SHARED_FILE_BYTES,
): Promise<SharedFile> {
  const computerPath = source.computer
    ? computerPathFor(requested, source.computer)
    : null;
  if (source.computer && computerPath !== null) {
    /*
     * THE NAME IS CHECKED BEFORE THE COMPUTER IS ASKED ANYTHING. The computer does not know this
     * deployment's private names, and a direct `.env` or `id_rsa` must not even become a request
     * to it. The real path comes back with the answer for the names that only look innocent.
     */
    const rulePath = isAbsolute(computerPath)
      ? computerPath
      : join(source.computer.workspace, computerPath);
    const ruleRequested = isAbsolute(requested)
      ? requested
      : join(source.computer.workspace, requested);
    if (isRefusedPath(rulePath) || isRefusedPath(ruleRequested))
      throw new SharedFileRefused(PRIVATE_FILE);
    const file = await source.computer.share(computerPath, maxBytes);
    /*
     * THE ANSWER NAMES THE FILE IT OPENED, AND THAT NAME IS CHECKED TOO. `computerShareFor` does this
     * against the HTTP header before reading a byte; repeating it here is what makes the rule a
     * property of `readShareFile` rather than of one implementation of `ShareComputer`.
     */
    if (
      file.workspacePath === null ||
      isRefusedPath(
        isAbsolute(file.workspacePath)
          ? file.workspacePath
          : join(source.computer.workspace, file.workspacePath),
      )
    )
      throw new SharedFileRefused(PRIVATE_FILE);
    return { name: file.name, bytes: file.bytes, size: file.bytes.byteLength };
  }
  if (source.roots.length === 0 && !source.computer)
    throw new SharedFileRefused(NO_SHARE_FOLDER);
  return readSharedFile({
    path: requested,
    roots: source.roots,
    ...(source.profileRoots ? { profileRoots: source.profileRoots } : {}),
  });
}
