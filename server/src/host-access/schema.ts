import type { ApprovalUndoFile } from "../approvals/types";

export const HOST_ACCESS_DESKTOP_LEASE_MS = 15_000;

/**
 * How long a person has to answer a native approval (#562). The dialog is a sheet over the app and
 * the answer is a click; two minutes was short enough that somebody reading the command, or away
 * from the Mac, found "Allow once" inert because the broker had already failed the operation. The
 * desktop keeps the same window (`MAX_OPERATION_AGE_MS` in `host_access.rs`).
 */
export const HOST_ACCESS_OPERATION_TTL_MS = 10 * 60_000;

/**
 * What a desktop can announce it knows (#636/#639/#641). The server offers a feature's fields and
 * tools only to a desktop that listed it, so an older desktop keeps the older contract. The list
 * travels in POST /desktop/opened and in every poll: a server restart loses its memory and the
 * desktop does not reopen.
 */
export const HOST_ACCESS_FEATURES = [
  "run_command.timeoutMs",
  "run_command.background",
  "command_status",
  "command_stop",
  "read_file.range",
  "edit_file",
  /** Which system the desktop runs on, so the command's description can name it (#642). */
  "os.macos",
  "os.windows",
  /** The shell a command runs in: Git Bash where it exists, otherwise PowerShell (#642). */
  "shell.zsh",
  "shell.bash",
  "shell.powershell",
  /** The native engine with the system sandbox (#642); Automatic trusts it inside the folder. */
  "host_engine.native",
] as const;
export type HostAccessFeature = (typeof HOST_ACCESS_FEATURES)[number];
export function isHostAccessFeature(
  value: unknown,
): value is HostAccessFeature {
  return (
    typeof value === "string" &&
    (HOST_ACCESS_FEATURES as readonly string[]).includes(value)
  );
}
export function asHostAccessFeatures(
  value: unknown,
): HostAccessFeature[] | null {
  // A name this server does not know is ignored, not fatal: the desktop's engine also announces
  // names of its own ("host_engine.native"), and an older server must not refuse the whole poll.
  if (!Array.isArray(value) || value.length > 100) return null;
  if (!value.every((entry) => typeof entry === "string")) return null;
  return [...new Set(value.filter(isHostAccessFeature))];
}

export type HostAccessOperationKind =
  | "choose_folder"
  | "list_files"
  | "read_file"
  | "write_file"
  | "run_command"
  | "edit_file"
  | "command_status"
  | "command_stop"
  /** Put back what an Auto deletion moved to the Trash (#627). */
  | "restore"
  | "cancel"
  | "stop";

export type HostAccessGrant = {
  id: string;
  botId: string;
  actorId: string;
  displayName: string;
  /**
   * The canonical folder on the person's own computer, when the desktop sent one. Session-only, like
   * the grant: it is never written to the database. Absent from a desktop older than #206; then the
   * grant still works with relative paths, but the server cannot map an absolute path to it.
   */
  root?: string;
  revoked: boolean;
};

/**
 * Whether a `run_command` may carry the person's TurnoGit token (#570).
 *
 * `attached`: the command calls `gh`, or `git` against github.com, and no other network program
 * shares the line or the pipe. `separate`: it does call one of those, but another network program
 * is there too, so the token is withheld and the command is told to split itself. Absent: the
 * command does not need GitHub at all, and neither the file nor `GH_TOKEN` exists.
 */
export type HostAccessGithubAccess = "attached" | "remote" | "separate";

export type HostAccessDesktopOperation = {
  operationId: string;
  targetOperationId?: string;
  kind: HostAccessOperationKind;
  botId: string;
  actorId: string;
  grantId?: string;
  botName?: string;
  relativePath?: string;
  content?: string;
  command?: string;
  writable?: boolean;
  /** run_command: the desktop's own deadline; the server caps it at 540000 (#639). */
  timeoutMs?: number;
  /** run_command: start detached and answer a processId. */
  background?: boolean;
  /** `full` runs without the system sandbox; only the server puts it there (#645). */
  access?: "workspace" | "full";
  /** run_command: the model asked to leave the folder, with the reason it gave. */
  escalate?: { reason: string };
  /** command_status/command_stop: the process a previous background command returned. */
  processId?: string;
  /** command_status: how long the desktop may wait before answering; at most 30000. */
  waitMs?: number;
  /** read_file: first line, 1-based, and how many lines; lineCount is capped at 2000. */
  startLine?: number;
  lineCount?: number;
  /** edit_file: the exact old text, the replacement and whether every occurrence is replaced. */
  oldText?: string;
  newText?: string;
  replaceAll?: boolean;
  /**
   * For approval: this command is a write or a send, even when `writable` is false (a `git push`
   * that leaves the folder read-only). The desktop asks once per conversation for it (#562 item 5).
   */
  writeIntent?: boolean;
  /** For a command: the member's policy after the team cap, so the native dialog can say so. */
  commandPolicy?: "ask" | "allow" | "never";
  /**
   * The mode the server decided this operation under (#627), and whether that decision is final.
   * A new server has already asked the person in the conversation when it had to, so the desktop
   * must not draw its own box a second time. Absent on an older server keeps the desktop's #562
   * floor exactly as it was.
   */
  approvalMode?: "auto" | "manual" | "full";
  skipConfirmation?: boolean;
  /** For a restore: which Auto deletion to put back. */
  undoId?: string;
  /**
   * For a restore: where each file was and where the Trash holds it. Sent from the persisted row,
   * so a desktop that restarted can still put the files back without its own memory.
   */
  undoFiles?: ApprovalUndoFile[];
  /**
   * The conversation that asked (#562 item 5). The desktop keeps "allow in this conversation"
   * against it, so a write allowed once stays allowed for this thread and no other.
   */
  conversationId?: string;
  /**
   * What the desktop does with a destructive command after the person approves. `delete` goes
   * through the local Trash guard; `git` is a history operation and runs after the approval.
   * Absent means the older, safe `delete` path.
   */
  destructiveKind?: "delete" | "git" | "write" | "run";
  /**
   * For a command: whether the server will hand this one's TurnoGit token (#570). A desktop only
   * asks the token door when this is `attached`, or resolves a named remote before asking when it
   * is `remote`; `separate` makes `gh`/git say to split the line.
   */
  githubAccess?: HostAccessGithubAccess;
  /**
   * For `githubAccess: "remote"`: the git remote the command names (or `origin` when it names
   * none). The desktop resolves it in the approved folder and the token door checks the URL.
   */
  githubRemote?: string;
  expiresAt?: number;
};

export type HostAccessDesktopResult = {
  operationId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  grant?: {
    grantId: string;
    displayName: string;
    /** The canonical host path, when the desktop is new enough to send it (#206). */
    root?: string;
  };
};

export type HostAccessDesktopPollResponse = {
  operations: HostAccessDesktopOperation[];
  leaseMs: number;
  /** The desktop's announcement, echoed so a restarted server's answer is self-describing. */
  features?: HostAccessFeature[];
};

export type HostAccessStatus = {
  grants: HostAccessGrant[];
  pending: HostAccessDesktopOperation[];
  connected: boolean;
};

/**
 * One Auto deletion that can still be put back (#627), as the conversation's "Apagou · Desfazer"
 * line reads it. It is the contract's `{ behaviour: "allow", allowedWithUndo }` plus what the line
 * needs to sit in the right conversation.
 */
export type HostAccessUndoView = {
  behaviour: "allow";
  allowedWithUndo: { undoId: string; label: string };
  threadId?: string;
  botId: string;
  at: string;
  state: "available" | "restored" | "gone";
};

/**
 * What `GET /api/host-access` answers: the broker's status, and whether this OpenBot has a desktop
 * host at all. Only OpenBot Desktop gives the server one (`OPENBOT_DESKTOP_HOST_TOKEN`), so a server
 * started any other way can never reach a folder, and the page says so instead of waiting for it.
 */
export type HostAccessPolicyStatus = {
  canGrantFolders: boolean;
  /** Why not, when it is false; the screen chooses the sentence from it. */
  reason: "admin" | "use_bots" | "local_computer" | "unavailable" | null;
  /** The desktop always asks before an edit or a command; this is not a switch (design row 2). */
  writesAlwaysAsk: true;
};

export type HostAccessRouteStatus = HostAccessStatus & {
  desktop: boolean;
  policy: HostAccessPolicyStatus;
};

export function asHostAccessDesktopResult(
  value: unknown,
): HostAccessDesktopResult | null {
  if (!value || typeof value !== "object") return null;
  const result = value as Partial<HostAccessDesktopResult>;
  if (typeof result.operationId !== "string" || !result.operationId)
    return null;
  if (typeof result.ok !== "boolean") return null;
  if (!result.ok) {
    return {
      operationId: result.operationId,
      ok: false,
      error:
        typeof result.error === "string" && result.error.trim()
          ? result.error
          : "The native host operation failed.",
    };
  }
  const grant = result.grant;
  return {
    operationId: result.operationId,
    ok: true,
    ...("result" in result ? { result: result.result } : {}),
    ...(grant &&
    typeof grant === "object" &&
    typeof grant.grantId === "string" &&
    grant.grantId &&
    typeof grant.displayName === "string" &&
    grant.displayName
      ? {
          grant: {
            grantId: grant.grantId,
            displayName: grant.displayName,
            ...(typeof grant.root === "string" && grant.root.trim()
              ? { root: grant.root }
              : {}),
          },
        }
      : {}),
  };
}

/** A folder the desktop still holds after the server stopped answering. See `#426`. */
export type HostAccessHeldGrant = {
  grantId: string;
  botId: string;
  actorId: string;
  displayName: string;
  /** The canonical host path, when the desktop is new enough to send it (#206). */
  root?: string;
};

/**
 * The body of `POST /api/host-access/desktop/restore`, read strictly.
 *
 * THE DESKTOP IS THE ONE THAT HELD THEM, so this is the server being TOLD what exists, not asked.
 * Every field is checked because the answer decides whether a folder stays open: an entry without a
 * grant id could not be matched to anything, and one without the actor who granted it could be
 * handed to the wrong person. An empty list is valid and means "nothing was held".
 */
export function asHostAccessHeldGrants(
  value: unknown,
): HostAccessHeldGrant[] | null {
  if (!value || typeof value !== "object") return null;
  const grants = (value as { grants?: unknown }).grants;
  if (!Array.isArray(grants)) return null;
  const read: HostAccessHeldGrant[] = [];
  for (const entry of grants) {
    if (!entry || typeof entry !== "object") return null;
    const grant = entry as Record<string, unknown>;
    const { grantId, botId, actorId, displayName, root } = grant;
    if (
      typeof grantId !== "string" ||
      !grantId ||
      typeof botId !== "string" ||
      !botId ||
      typeof actorId !== "string" ||
      !actorId ||
      typeof displayName !== "string"
    ) {
      return null;
    }
    read.push({
      grantId,
      botId,
      actorId,
      displayName,
      ...(typeof root === "string" && root.trim() ? { root } : {}),
    });
  }
  return read;
}
