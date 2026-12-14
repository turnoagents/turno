import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { APPROVAL_LOST_ON_RESTART } from "@openbot/shared/approval-outcomes";
import {
  type ApprovalCandidate,
  type ApprovalGate,
  type ApprovalUndoFile,
  currentApprovalContext,
  type HostCommandPolicy,
  type HostGuard,
} from "../approvals/types";
import type { ApprovalUndoStore } from "../approvals/undo-store";
import {
  createHostBackgroundProcessRegistry,
  type HostBackgroundProcessRecord,
} from "./background-processes";
import {
  classifyHostCommand,
  classifyOutboundCommand,
  githubAccessFor,
  gitWritePathRefusal,
  gitWriteRefusal,
  hostGuardFor,
  simpleRmTargets,
} from "./destructive";
import {
  asHostAccessFeatures,
  HOST_ACCESS_DESKTOP_LEASE_MS,
  HOST_ACCESS_OPERATION_TTL_MS,
  type HostAccessDesktopOperation,
  type HostAccessDesktopPollResponse,
  type HostAccessDesktopResult,
  type HostAccessFeature,
  type HostAccessGrant,
  type HostAccessOperationKind,
  type HostAccessStatus,
  type HostAccessUndoView,
} from "./schema";

export type { HostBackgroundProcessRecord } from "./background-processes";

export class HostAccessRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostAccessRefusedError";
  }
}

/**
 * The desktop's answer to a command that went to the Trash with an undo id: the sentence the Bot
 * reads, plus where each file went. Anything else (an older desktop, a malformed answer) is not an
 * undo; the caller keeps the sentence and offers no button.
 */
function undoResultOf(
  value: unknown,
): { output: string; files: ApprovalUndoFile[] } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { output, undoFiles } = value as {
    output?: unknown;
    undoFiles?: unknown;
  };
  if (typeof output !== "string" || !Array.isArray(undoFiles)) return null;
  const files = undoFiles.flatMap((file): ApprovalUndoFile[] => {
    if (!file || typeof file !== "object") return [];
    const { origin, trashed } = file as {
      origin?: unknown;
      trashed?: unknown;
    };
    return typeof origin === "string" &&
      origin.length > 0 &&
      typeof trashed === "string" &&
      trashed.length > 0
      ? [{ origin, trashed }]
      : [];
  });
  return files.length > 0 ? { output, files } : null;
}

type TimerHandle = ReturnType<typeof setTimeout>;

type OperationState = {
  operation: HostAccessDesktopOperation;
  actorId: string;
  botId: string;
  grantId?: string;
  /** When the run asked for it, on this server's clock: see `openedDesktop`. */
  queuedAt: number;
  leasedUntil: number | null;
  expiresAt: number | null;
  expiryTimer: TimerHandle | null;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  settled: boolean;
};

type HostAccessBrokerOptions = {
  approvalGate?: ApprovalGate;
  /**
   * The member's command policy after the team cap (the stricter applies): ask, allow, or never.
   * `never` is refused here before anything reaches the computer. `ask` and `allow` are carried to
   * the desktop, whose #562 floor is the same for both: reads run directly, writes ask once per
   * conversation, destructive commands always ask. The server's gate (safety requirements, rules,
   * auto-review) still applies. Absent means ask.
   */
  commandPolicy?: (actorId: string) => Promise<HostCommandPolicy>;
  /** The policy, the mode and who made it `never`, so a blocked card can say company or person. */
  commandPolicyDetail?: (
    actorId: string,
    botId?: string,
  ) => Promise<{
    policy: HostCommandPolicy;
    blockedBy: "company" | "person" | null;
    mode?: "auto" | "manual" | "full";
  }>;
  /**
   * Whether the approval gate in front of this broker is the server's own policy store. When it is,
   * the gate has already asked the person in the conversation when it had to, so the desktop must
   * not ask again with its native box (#627). An older server, or a fake gate, leaves the desktop's
   * #562 floor as it was.
   */
  policyDecides?: boolean;
  /**
   * Where an Auto deletion's undo lives between server restarts (#627). Absent keeps the broker's
   * in-memory map, which is enough for tests and for a deployment with no database.
   */
  undoStore?: ApprovalUndoStore;
  /**
   * Optional directory on disk where background process records (`processId`, `grantId`, `pid`,
   * partial output) are persisted so a restarted server instance recovers background jobs (#636).
   */
  jobsDir?: string;
  /**
   * Called for a destructive command a `never` refused, before the throw: it records the blocked
   * item the conversation draws. It never makes the command run.
   */
  onBlocked?: (input: {
    candidate: ApprovalCandidate;
    hostGuard: HostGuard;
    blockedBy: "company" | "person";
    blockedReason: string;
  }) => Promise<unknown>;
  desktopLeaseMs?: number;
  operationTtlMs?: number;
  /**
   * The server and the desktop share this machine (single-user). Only then may the background
   * registry signal a recorded PID; a remote server must not touch a PID that belongs to the
   * person's Mac, where the desktop's own revocation kills the process group.
   */
  localHost?: boolean;
};

export type HostAccessBroker = ReturnType<typeof createHostAccessBroker>;

export function createHostAccessBroker(
  now: () => number = Date.now,
  options: HostAccessBrokerOptions = {},
) {
  const desktopLeaseMs = options.desktopLeaseMs ?? HOST_ACCESS_DESKTOP_LEASE_MS;
  const operationTtlMs = options.operationTtlMs ?? HOST_ACCESS_OPERATION_TTL_MS;
  const grants = new Map<string, HostAccessGrant>();
  const operations = new Map<string, OperationState>();
  const backgroundRegistry = createHostBackgroundProcessRegistry({
    jobsDir: options.jobsDir,
    now,
    ...(options.localHost
      ? {
          stopProcess: (pid: number) => {
            try {
              process.kill(-pid, "SIGTERM");
            } catch {
              // Not a group leader; the direct PID below is the fallback.
            }
            try {
              process.kill(pid, "SIGTERM");
            } catch {
              // Already exited.
            }
            const escalate = setTimeout(() => {
              try {
                process.kill(-pid, "SIGKILL");
              } catch {
                // Already exited.
              }
              try {
                process.kill(pid, "SIGKILL");
              } catch {
                // Already exited.
              }
            }, 500);
            escalate.unref?.();
          },
        }
      : {}),
  });
  /**
   * The Auto deletions this process let run and that can still be put back (#627). It is in memory,
   * like the folder grants: a server restart ends the line's undo, and the file itself is still in
   * the Trash. The desktop keeps the original and Trash paths, because only it has the Trash.
   */
  const undos = new Map<
    string,
    {
      actorId: string;
      botId: string;
      grantId: string;
      label: string;
      /** What the desktop reported when it moved the files; empty until its answer. */
      files: ApprovalUndoFile[];
      threadId?: string;
      at: string;
      state: "available" | "restoring" | "restored" | "gone";
    }
  >();
  let desktopConnectedUntil: number | null = null;
  /** What each desktop last announced; a restart empties it, so every poll repeats the list. */
  const desktopFeatures = new Map<string, HostAccessFeature[]>();
  /*
   * Whether the desktop that will run this member's operation has the native host engine (#645).
   * The installation's own desktop polls without an actor (key "") and leases every member's
   * operations, so a member with no desktop of their own is served by it: its announcement is the
   * one that counts. A member's own desktop, when it announced, speaks for itself.
   */
  const nativeDesktopFor = (actorId?: string): boolean =>
    (
      desktopFeatures.get(actorId ?? "") ??
      desktopFeatures.get("") ??
      []
    ).includes("host_engine.native");
  /** A company has one worker per member; this is the lease of the member's own desktop (#551). */
  const memberConnectedUntil = new Map<string, number>();
  let desktopLeaseTimer: TimerHandle | null = null;

  function unrefTimer(timer: TimerHandle) {
    if (typeof timer === "object" && "unref" in timer) {
      (timer as { unref: () => void }).unref();
    }
  }

  /*
   * WHO IS HOLDING A POLL FOR WORK (#2663). A desktop that asks `?wait=` waits here instead of
   * asking every second. Every operation set in the queue wakes them; a waiter that finds nothing
   * for itself goes back to waiting. The set is in memory, like the queue: a restart ends both.
   */
  const desktopWaiters = new Set<() => void>();

  function notifyDesktopWaiters() {
    for (const wake of [...desktopWaiters]) wake();
  }

  function publicGrant(grant: HostAccessGrant): HostAccessGrant {
    return { ...grant };
  }

  function queueCancelFor(state: OperationState) {
    const cancelOperation: HostAccessDesktopOperation = {
      operationId: randomUUID(),
      targetOperationId: state.operation.operationId,
      kind: "cancel",
      botId: state.botId,
      actorId: state.actorId,
      ...(state.grantId ? { grantId: state.grantId } : {}),
    };
    const cancelState: OperationState = {
      operation: cancelOperation,
      actorId: state.actorId,
      botId: state.botId,
      grantId: state.grantId,
      queuedAt: now(),
      leasedUntil: null,
      expiresAt: now() + operationTtlMs,
      expiryTimer: null,
      resolve: () => {},
      reject: () => {},
      settled: false,
    };
    // A cancel is addressed to a desktop that may never come back for it, and this map has no
    // other bound on it: nothing but `resolveDesktopOperation` ever removed one, so a worker that
    // did not return left the entry here for the life of the process, growing `operations` by one
    // per abandoned operation and leaving `statusFor` reporting it to the person as pending
    // forever. Expiring on the same clock as any other queued operation keeps the window open
    // long enough for a desktop that reconnects to still be told to stop, and gives up on one that
    // does not. Deleted rather than failed, because a cancel has nobody left to reject.
    cancelState.expiryTimer = setTimeout(() => {
      operations.delete(cancelOperation.operationId);
    }, operationTtlMs);
    unrefTimer(cancelState.expiryTimer);
    operations.set(cancelOperation.operationId, cancelState);
    notifyDesktopWaiters();
  }

  /**
   * Tell the desktop to end one grant, without ending the member's other folders. The desktop
   * already understands a cancel carrying a grant id: it revokes that grant and removes the
   * containers started inside it (`host_access.rs::cancel_or_stop`).
   */
  function queueGrantCancel(grant: HostAccessGrant) {
    const operation: HostAccessDesktopOperation = {
      operationId: randomUUID(),
      kind: "cancel",
      botId: grant.botId,
      actorId: grant.actorId,
      grantId: grant.id,
    };
    const state: OperationState = {
      operation,
      actorId: grant.actorId,
      botId: grant.botId,
      grantId: grant.id,
      queuedAt: now(),
      leasedUntil: null,
      expiresAt: now() + operationTtlMs,
      expiryTimer: null,
      resolve: () => {},
      reject: () => {},
      settled: false,
    };
    state.expiryTimer = setTimeout(() => {
      operations.delete(operation.operationId);
    }, operationTtlMs);
    unrefTimer(state.expiryTimer);
    operations.set(operation.operationId, state);
    notifyDesktopWaiters();
  }

  function queueStopFor(actorId: string) {
    const stopOperation: HostAccessDesktopOperation = {
      operationId: randomUUID(),
      kind: "stop",
      botId: "*",
      actorId,
    };
    const stopState: OperationState = {
      operation: stopOperation,
      actorId,
      botId: stopOperation.botId,
      queuedAt: now(),
      leasedUntil: null,
      expiresAt: now() + operationTtlMs,
      expiryTimer: null,
      resolve: () => {},
      reject: () => {},
      settled: false,
    };
    // A stop is addressed to a desktop that may never come back for it, for the same reason a
    // cancel is: nothing but `resolveDesktopOperation` ever removed this entry, so a worker that
    // never polled left it here for the life of the process, growing `operations` by one per press
    // of Stop and leaving `statusFor` reporting it to the person as pending for ever. Deleted rather
    // than failed, because a stop has nobody left to reject: it used to be built by `enqueue` and
    // discarded with `void`, so it carried a promise nobody held, and a second Stop failed it
    // through that promise with no handler attached.
    stopState.expiryTimer = setTimeout(() => {
      operations.delete(stopOperation.operationId);
    }, operationTtlMs);
    unrefTimer(stopState.expiryTimer);
    operations.set(stopOperation.operationId, stopState);
    notifyDesktopWaiters();
  }

  function failOperation(state: OperationState, reason: string) {
    if (state.settled) return;
    state.settled = true;
    if (state.expiryTimer) clearTimeout(state.expiryTimer);
    operations.delete(state.operation.operationId);
    if (state.operation.kind !== "cancel" && state.operation.kind !== "stop") {
      queueCancelFor(state);
    }
    state.reject(new HostAccessRefusedError(reason));
  }

  function expireDesktopLeaseIfNeeded() {
    if (desktopConnectedUntil === null || desktopConnectedUntil > now()) return;
    if (desktopLeaseTimer) {
      clearTimeout(desktopLeaseTimer);
      desktopLeaseTimer = null;
    }
    desktopConnectedUntil = null;
    memberConnectedUntil.clear();
    /*
     * THE FOLDER IS NOT THE SESSION (#577). A desktop that closed, updated or lost its lease is
     * offline; the approval the person gave it is not withdrawn, and marking it revoked here made
     * the next restore refuse the very folder that was still in the registry. Only the person
     * removing it, or the path disappearing on the desktop, ends a grant.
     */
    const affected = [...operations.values()].filter(
      (state) =>
        state.operation.kind !== "cancel" && state.operation.kind !== "stop",
    );
    for (const state of affected) {
      failOperation(
        state,
        "The native host worker disconnected before the operation finished.",
      );
    }
  }

  /** Whether this member's desktop answered recently enough to carry a restore. */
  function requireConnected(actorId: string) {
    expireDesktopLeaseIfNeeded();
    const until = memberConnectedUntil.get(actorId);
    if (until === undefined || until <= now())
      throw new HostAccessRefusedError(
        "Your computer is not connected right now, so nothing was put back.",
      );
  }

  function scheduleDesktopLeaseExpiry() {
    if (desktopLeaseTimer) clearTimeout(desktopLeaseTimer);
    desktopLeaseTimer = setTimeout(() => {
      expireDesktopLeaseIfNeeded();
    }, desktopLeaseMs);
    unrefTimer(desktopLeaseTimer);
  }

  function pendingOperations(actorId?: string): HostAccessDesktopOperation[] {
    return [...operations.values()]
      .filter((state) => !state.settled)
      .filter((state) => !actorId || state.actorId === actorId)
      .map((state) => ({ ...state.operation }));
  }

  function enqueue<T>(operation: HostAccessDesktopOperation): Promise<T> {
    const expiresAt =
      operation.kind === "cancel" || operation.kind === "stop"
        ? null
        : now() + operationTtlMs;
    const operationWithExpiry =
      expiresAt === null ? operation : { ...operation, expiresAt };
    return new Promise<T>((resolve, reject) => {
      const state: OperationState = {
        operation: operationWithExpiry,
        actorId: operation.actorId,
        botId: operation.botId,
        grantId: operation.grantId,
        queuedAt: now(),
        leasedUntil: null,
        expiresAt,
        expiryTimer: null,
        resolve: resolve as (value: unknown) => void,
        reject,
        settled: false,
      };
      if (expiresAt !== null) {
        state.expiryTimer = setTimeout(() => {
          failOperation(
            state,
            "The native host approval expired before the operation finished.",
          );
        }, operationTtlMs);
        unrefTimer(state.expiryTimer);
      }
      operations.set(operation.operationId, state);
      notifyDesktopWaiters();
    });
  }

  function requireGrant(input: {
    grantId: string;
    botId: string;
    actorId: string;
  }) {
    const grant = grants.get(input.grantId);
    if (!grant || grant.revoked) {
      throw new HostAccessRefusedError(
        "That folder grant is no longer available.",
      );
    }
    if (grant.botId !== input.botId || grant.actorId !== input.actorId) {
      throw new HostAccessRefusedError(
        "That folder was not granted to this Bot and person.",
      );
    }
    return grant;
  }

  return {
    requestFolderGrant(input: {
      botId: string;
      botName: string;
      actorId: string;
      writable?: boolean;
    }): Promise<HostAccessGrant> {
      expireDesktopLeaseIfNeeded();
      return enqueue<HostAccessGrant>({
        operationId: randomUUID(),
        kind: "choose_folder",
        botId: input.botId,
        botName: input.botName,
        actorId: input.actorId,
        writable: input.writable === true,
      });
    },

    rememberGrant(grant: HostAccessGrant) {
      expireDesktopLeaseIfNeeded();
      grants.set(grant.id, publicGrant(grant));
    },

    /**
     * A DESKTOP REOPENED, SO WHAT WAS WAITING ON IT IS OVER (#601).
     *
     * The native box the person never answered lived in the desktop's process: a quit, a crash or
     * an update takes it with it, and nothing reopens it. The operation, though, lived HERE, and
     * the run that asked for it kept waiting on this promise — the conversation said "Working…",
     * the thread lock stayed held, and the person's next message queued behind a turn whose
     * approval was gone. The only thing that ended it was the operation's own ten minutes
     * (HOST_ACCESS_OPERATION_TTL_MS), and before that a server restart.
     *
     * So a desktop that reports it reopened ends the operations this server queued for a session
     * that is no longer there. `startedAt` is when that desktop process began, and an operation
     * queued before it cannot belong to it. The rejection is the same sentence a refusal carries:
     * the Bot reads it as "not run" and asks again if it still needs to, and the person sees it on
     * the step (#601, and the card's text lives in shared/approval-outcomes.ts).
     *
     * SCOPED AS THE APPROVAL STORE IS (#577): a member's desktop only ends that member's
     * operations, and only those on a folder it says it holds. The installation's own worker has
     * no actor and speaks for the machine, as it does when it polls.
     *
     * A CLOCK, NOT A GUARANTEE. A desktop whose clock is behind this server could name a start
     * before an operation it is actually holding; the cost of that mistake is one refusal and a
     * Bot asking again, never a command run unasked.
     */
    openedDesktop(input: {
      startedAt: number;
      grantIds: readonly string[];
      actorId?: string;
      features?: readonly HostAccessFeature[];
    }): number {
      expireDesktopLeaseIfNeeded();
      if (input.features) {
        desktopFeatures.set(
          input.actorId ?? "",
          asHostAccessFeatures([...input.features]) ?? [],
        );
      }
      const held = new Set(input.grantIds);
      let ended = 0;
      for (const state of [...operations.values()]) {
        if (state.settled) continue;
        if (
          state.operation.kind === "cancel" ||
          state.operation.kind === "stop"
        )
          continue;
        if (input.actorId !== undefined && state.actorId !== input.actorId)
          continue;
        // A folder this desktop does not hold is another desktop's, or another person's.
        if (state.grantId !== undefined && !held.has(state.grantId)) continue;
        if (state.queuedAt >= input.startedAt) continue;
        failOperation(state, APPROVAL_LOST_ON_RESTART);
        ended += 1;
      }
      return ended;
    },

    /**
     * Takes back the folders the desktop held while this server was restarting (#426), and answers
     * with the ids it accepted. The desktop ends every grant whose id is absent.
     *
     * FAIL CLOSED, AND THE CALLER CHECKS WHO (#426 review). This function decides only what it can
     * decide from what it holds: a grant it still knows wins over the desktop's copy (a person may
     * have revoked it, or Stop may be on its way), and a revoked one stays ended. It does NOT verify
     * the person or the Bot — it has no store — so the ROUTE does, before calling: the actor must
     * exist and not have been removed, `canUseBot` must allow that Bot, and a deleted Bot is out.
     * What comes back is what both agreed on, and the desktop ends the rest.
     *
     * A GRANT IS NOT A PERMISSION TO DO ANYTHING BY ITSELF: it names a folder the person approved
     * for one Bot, and every use of it still passes the command policy, the approval gate and the
     * audit trail. Restoring it returns the person to where they were, not to more than they had.
     */
    restoreHeldGrants(
      held: {
        grantId: string;
        botId: string;
        actorId: string;
        displayName: string;
        root?: string;
      }[],
    ): string[] {
      expireDesktopLeaseIfNeeded();
      const restored: string[] = [];
      for (const grant of held) {
        const known = grants.get(grant.grantId);
        // Already here: this server never lost it, and the desktop's copy cannot change it.
        if (known) {
          if (!known.revoked) restored.push(known.id);
          continue;
        }
        grants.set(grant.grantId, {
          id: grant.grantId,
          botId: grant.botId,
          actorId: grant.actorId,
          displayName: grant.displayName,
          ...(grant.root ? { root: grant.root } : {}),
          revoked: false,
        });
        restored.push(grant.grantId);
      }
      return restored;
    },

    async callHost(
      input: {
        kind:
          | "list_files"
          | "read_file"
          | "write_file"
          | "edit_file"
          | "run_command"
          | "command_status"
          | "command_stop";
        botId: string;
        actorId: string;
        grantId: string;
        relativePath?: string;
        content?: string;
        command?: string;
        writable?: boolean;
        timeoutMs?: number;
        background?: boolean;
        processId?: string;
        waitMs?: number;
        startLine?: number;
        lineCount?: number;
        oldText?: string;
        newText?: string;
        replaceAll?: boolean;
        /** Full access for this command (#645); only the server decides it. */
        access?: "workspace" | "full";
        /** The model asks to leave the folder, with the reason it gave. */
        escalate?: { reason: string };
        /**
         * A person reading the file in the app's preview (#664): the grant is still checked, but
         * this never asks for approval and never depends on the agent's mode. Only `read_file`.
         */
        personRead?: boolean;
      },
      hooks?: {
        /**
         * Called as the operation goes to the desktop, after every check here has passed and never
         * for one refused or answered from storage. The Bot's tools write the action's Activity row
         * here, so the row is on the trail before the desktop can act, as a computer's is.
         */
        onDispatch?: () => Promise<void>;
        /**
         * Called as soon as the server classifies the command as destructive, before the gate and
         * before a `never` refusal. The tool puts the reason on the audit row it is about to write.
         */
        onDestructive?: (reason: string) => void | Promise<void>;
      },
    ): Promise<unknown> {
      expireDesktopLeaseIfNeeded();
      /*
       * Read before any await: the continuation lives in an AsyncLocalStorage, and this is the
       * conversation the desktop will remember "allow in this conversation" against (#562 item 5).
       */
      const conversationId = currentApprovalContext()?.threadId;
      try {
        requireGrant({
          grantId: input.grantId,
          botId: input.botId,
          actorId: input.actorId,
        });
      } catch (error) {
        return Promise.reject(error);
      }
      const grant = requireGrant(input);
      /*
       * A PERSON'S READ (#664). The preview is the person opening a file the agent already worked
       * on: it is not a new instruction to the agent, so it must not ask for approval nor depend on
       * the agent's mode. The grant is still the same one, checked here and by the desktop; only a
       * read can take this path.
       */
      if (input.personRead) {
        if (input.kind !== "read_file")
          return Promise.reject(
            new HostAccessRefusedError(
              "A person's preview can only read a file.",
            ),
          );
        return enqueue<unknown>({
          operationId: randomUUID(),
          kind: "read_file",
          botId: input.botId,
          actorId: input.actorId,
          grantId: input.grantId,
          ...(input.relativePath ? { relativePath: input.relativePath } : {}),
          ...(input.startLine !== undefined
            ? { startLine: input.startLine }
            : {}),
          ...(input.lineCount !== undefined
            ? { lineCount: input.lineCount }
            : {}),
        });
      }
      /*
       * Following up a process is not a new action on the folder: the approval was the command that
       * started it, and the desktop scopes the processId to the same Bot, person and grant. Queued
       * directly, with no card and no policy decision.
       */
      if (input.kind === "command_status" || input.kind === "command_stop") {
        if (!input.processId)
          return Promise.reject(
            new HostAccessRefusedError("A processId is required."),
          );
        return enqueue<unknown>({
          operationId: randomUUID(),
          kind: input.kind,
          botId: input.botId,
          actorId: input.actorId,
          grantId: input.grantId,
          processId: input.processId,
          ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
        });
      }
      const forbiddenGit =
        input.kind === "run_command" && input.command
          ? gitWriteRefusal(input.command)
          : (input.kind === "write_file" || input.kind === "edit_file") &&
              input.relativePath
            ? // A path write is refused before any approval (#626); the desktop's read-only
              // `.git` bind would otherwise fail inside the container and the old write path
              // would still report "Wrote file".
              gitWritePathRefusal(input.relativePath)
            : null;
      if (forbiddenGit)
        return Promise.reject(new HostAccessRefusedError(forbiddenGit));
      /*
       * The server's own floor, before any policy: a command the classifier calls destructive asks
       * even when the person or team set `hostCommands: allow`. The hook lets the tool put the
       * reason on the audit row, including for a `never` that refuses before the gate.
       */
      const destructive =
        input.kind === "run_command" && input.command
          ? classifyHostCommand(input.command, grant.root, input.relativePath)
          : null;
      const hostGuard =
        destructive && input.command
          ? hostGuardFor(input.command, destructive)
          : null;
      /*
       * #570: only a command that calls `gh`/`git` for github.com, with no other network program
       * on the line or in the pipe, may carry the person's TurnoGit token. The desktop reads this
       * to decide whether to ask; the token door checks it again.
       */
      const github =
        input.kind === "run_command" && input.command
          ? githubAccessFor(input.command)
          : null;
      if (input.kind === "run_command" && input.background && github)
        return Promise.reject(
          new HostAccessRefusedError(
            "A command with the person's GitHub token cannot run in the background.",
          ),
        );
      if (destructive) await hooks?.onDestructive?.(destructive.reason);
      /*
       * A send is a write for approval even when the agent marked it `writable: false`: with
       * internet on, `git push`, `gh issue create` and `curl -X POST` would otherwise leave with
       * no box. The folder stays read-only for these; only the approval follows the write rule.
       */
      const outbound =
        input.kind === "run_command" && input.command
          ? classifyOutboundCommand(input.command)
          : null;
      const writeIntent =
        input.kind === "write_file" ||
        input.kind === "edit_file" ||
        (input.kind === "run_command" &&
          (input.writable === true ||
            destructive !== null ||
            outbound !== null));
      // No await unless something is configured: the operation is then queued synchronously, which
      // is what a desktop poll racing this call relies on.
      const detail =
        input.kind === "run_command" && options.commandPolicyDetail
          ? await options.commandPolicyDetail(input.actorId, input.botId)
          : undefined;
      const commandPolicy =
        detail?.policy ??
        (input.kind !== "run_command"
          ? undefined
          : options.commandPolicy
            ? await options.commandPolicy(input.actorId)
            : "ask");
      // Absent means an older policy source: Manual is the safe reading, because it asks.
      const mode = detail?.mode ?? "manual";
      const candidate: ApprovalCandidate = {
        actorId: input.actorId,
        botId: input.botId,
        toolRef: `host/${input.kind}`,
        effect: writeIntent ? "write" : "read",
        scope: input.grantId,
        args: input,
        ...(destructive ? { hostDestructiveReason: destructive.reason } : {}),
        ...(hostGuard ? { hostGuard } : {}),
        ...(outbound ? { hostOutboundReason: outbound.reason } : {}),
        ...(commandPolicy ? { hostCommandPolicy: commandPolicy } : {}),
        ...(nativeDesktopFor(input.actorId)
          ? { hostNative: true as const }
          : {}),
        ...(input.escalate?.reason
          ? { hostEscalateReason: input.escalate.reason }
          : {}),
        target: {
          grantId: grant.id,
          displayName: grant.displayName,
          relativePath: input.relativePath ?? "",
          // What the card and the trail name a command by. See `targetSubject`.
          ...(input.command ? { command: input.command } : {}),
          ...(destructive ? { destructiveReason: destructive.reason } : {}),
        },
        continuation: currentApprovalContext(),
      };
      if (commandPolicy === "never") {
        if (destructive && hostGuard && options.onBlocked) {
          const blockedBy = detail?.blockedBy ?? "company";
          const blockedReason =
            blockedBy === "person"
              ? "Você desligou comandos no computador; esse comando destrutivo não roda."
              : "A sua empresa não deixa um agente executar esse comando destrutivo.";
          const guard: HostGuard = { ...hostGuard, blockedBy, blockedReason };
          await options.onBlocked({
            candidate: { ...candidate, hostGuard: guard },
            hostGuard: guard,
            blockedBy,
            blockedReason,
          });
        }
        throw new HostAccessRefusedError(
          "Commands on your computer are set to never run, by you or by your team. Change it in Settings → Approvals if you want Bots to run commands here.",
        );
      }
      if (destructive && !options.approvalGate)
        throw new HostAccessRefusedError(
          "That command is destructive and this deployment has no approval available, so it will not run.",
        );
      // Safety requirements, rules and auto-review apply whatever the command policy is.
      const approval =
        options.approvalGate && (await options.approvalGate(candidate));
      if (approval && "replay" in approval) return approval.replay;
      /*
       * A gate that returned nothing said "allowed without asking". For a destructive command that
       * is the one answer the floor does not accept — unless the gate is the server's own policy
       * store, which either asked in the conversation or let a simple rm through in Auto with an
       * undo (#627). A fake gate, or a deployment without a policy, still gets the refusal.
       */
      if (
        destructive &&
        !approval &&
        options.policyDecides !== true &&
        !(mode === "auto" && hostGuard?.toTrash === "all")
      )
        throw new HostAccessRefusedError(
          "That destructive command was not approved, so it will not run.",
        );
      // The owner may revoke the grant while approval storage was being consulted.
      requireGrant(input);
      /*
       * AUTO, SIMPLE RM, INSIDE THE GRANT (#627): the desktop moves the files to the Trash, and the
       * conversation gets "Apagou · Desfazer". Only a command the server and the desktop both know
       * is a plain `rm` gets an undo id; anything the Trash guard would refuse stays without one.
       */
      const trashTargets =
        mode === "auto" &&
        input.kind === "run_command" &&
        input.command &&
        hostGuard?.toTrash === "all"
          ? simpleRmTargets(input.command)
          : null;
      const undoId = trashTargets ? randomUUID() : undefined;
      if (undoId && trashTargets) {
        undos.set(undoId, {
          actorId: input.actorId,
          botId: input.botId,
          grantId: input.grantId,
          label: trashTargets.map((target) => basename(target)).join(", "),
          files: [],
          ...(conversationId ? { threadId: conversationId } : {}),
          at: new Date(now()).toISOString(),
          state: "available",
        });
      }
      // Started before the operation is queued and awaited with it, so the queueing itself stays in
      // this tick (see above).
      const dispatched = hooks?.onDispatch?.();
      const queued = enqueue<unknown>({
        operationId: randomUUID(),
        kind: input.kind,
        botId: input.botId,
        actorId: input.actorId,
        grantId: input.grantId,
        ...(input.relativePath ? { relativePath: input.relativePath } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.command ? { command: input.command } : {}),
        ...(input.writable === true ? { writable: true } : {}),
        ...(input.timeoutMs !== undefined
          ? { timeoutMs: input.timeoutMs }
          : {}),
        ...(input.background === true ? { background: true } : {}),
        /*
         * FULL ONLY FROM THE OUTCOME, NEVER FROM THE MODEL'S INPUT (#645, advisor review). `mode` is
         * already capped by the team. `escalate` counts only behind the server's own policy store,
         * which asks a person for every escalation outside Full (policy.ts `escalated`), so reaching
         * this line with it means the person approved this command.
         */
        ...((mode === "full" ||
          (input.escalate && options.policyDecides === true)) &&
        nativeDesktopFor(input.actorId)
          ? { access: "full" as const }
          : {}),
        ...(input.processId ? { processId: input.processId } : {}),
        ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
        ...(input.startLine !== undefined
          ? { startLine: input.startLine }
          : {}),
        ...(input.lineCount !== undefined
          ? { lineCount: input.lineCount }
          : {}),
        ...(input.oldText !== undefined ? { oldText: input.oldText } : {}),
        ...(input.newText !== undefined ? { newText: input.newText } : {}),
        ...(input.replaceAll === true ? { replaceAll: true } : {}),
        ...(writeIntent ? { writeIntent: true } : {}),
        ...(commandPolicy ? { commandPolicy } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(github ? { githubAccess: github.access } : {}),
        ...(github?.access === "remote" ? { githubRemote: github.remote } : {}),
        // The server has already asked in the conversation when it had to; the desktop must not ask
        // a second time (#627). The pure `command_approval` remains for an older server.
        ...(options.policyDecides
          ? { approvalMode: mode, skipConfirmation: true }
          : {}),
        ...(undoId ? { undoId } : {}),
        /*
         * O MOTIVO VAI JUNTO PARA O COMPUTADOR DA PESSOA (#147). Quem apaga é o desktop, e é ele que
         * tem uma Lixeira; sem este campo a operação chega lá indistinguível de um `ls` e o guarda
         * não tem o que fazer. O servidor não executa o comando — ele diz por que o comando é
         * perigoso e deixa a decisão de como cumpri-lo com quem tem o sistema de arquivos.
         */
        ...(hostGuard
          ? {
              destructiveReason: hostGuard.reason,
              /*
               * A verdict without a kind is not a filesystem delete (#623). Sending "delete" made
               * the desktop take an unproven command through the Trash guard; "run" makes the
               * person's approval the control, which is what the card asks for.
               */
              /*
               * ONLY A SIMPLE `rm` IS A TRASH OPERATION (#645). A compound delete (`rm x && ...`,
               * `rm x &`) is approved as a command and runs under the system protection; sending
               * "delete" would make the desktop's Trash guard refuse it after the person approved.
               */
              destructiveKind:
                hostGuard.toTrash === "all"
                  ? "delete"
                  : destructive?.kind === "git"
                    ? "git"
                    : "run",
            }
          : {}),
      });
      try {
        const [result] = await Promise.all([queued, dispatched]);
        /*
         * The desktop reports where the Trash put each file, so the undo can be written down. An
         * older desktop answers only a sentence: no paths means no undo, and the file stays in the
         * Trash with nothing promising it can come back.
         */
        const undo = undoId ? undoResultOf(result) : null;
        if (undoId && undo) {
          const entry = undos.get(undoId);
          if (entry) entry.files = undo.files;
          if (options.undoStore)
            await options.undoStore
              .create({
                id: undoId,
                ownerUserId: input.actorId,
                botId: input.botId,
                threadId: conversationId ?? null,
                label:
                  entry?.label ??
                  trashTargets?.map((target) => basename(target)).join(", ") ??
                  "",
                files: undo.files,
                state: "available",
                createdAt: new Date(now()),
              })
              // The deletion already happened. A database that cannot hold the line costs the
              // undo, not a second claim that the command failed.
              .catch(() => undefined);
          await approval?.complete(undo.output);
          return undo.output;
        }
        if (undoId) undos.delete(undoId);
        if (input.kind === "run_command") {
          const enriched = backgroundRegistry.enrichRunCommandResult(
            {
              botId: input.botId,
              actorId: input.actorId,
              grantId: input.grantId,
              command: input.command,
              background: input.background,
            },
            result,
          );
          await approval?.complete(enriched);
          return enriched;
        }
        await approval?.complete(result);
        return result;
      } catch (error) {
        // Nothing reached the Trash, so there is nothing to put back.
        if (undoId) undos.delete(undoId);
        throw error;
      }
    },

    rememberBackgroundProcess(record: {
      processId: string;
      botId: string;
      actorId: string;
      grantId: string;
      pid?: number;
      command?: string;
      output?: string;
    }) {
      backgroundRegistry.remember(record);
    },

    backgroundProcessFor(input: {
      processId: string;
      botId: string;
      actorId: string;
      grantId?: string;
    }): { grantId: string; botId: string; actorId: string } | null {
      return backgroundRegistry.resolve(input, [...grants.values()]);
    },

    forgetBackgroundProcess(processId: string) {
      backgroundRegistry.forget(processId);
    },

    backgroundProcessesFor(
      botId: string,
      actorId: string,
    ): HostBackgroundProcessRecord[] {
      return backgroundRegistry.listFor(botId, actorId, [...grants.values()]);
    },

    /** The Auto deletions this person can still put back, newest first (#627). */
    async listUndos(actorId: string): Promise<HostAccessUndoView[]> {
      if (options.undoStore) {
        await options.undoStore.cleanup(actorId);
        const rows = await options.undoStore.list(actorId);
        return rows.map((row) => ({
          behaviour: "allow" as const,
          allowedWithUndo: { undoId: row.id, label: row.label },
          ...(row.threadId ? { threadId: row.threadId } : {}),
          botId: row.botId,
          at: row.createdAt.toISOString(),
          state: row.state === "restoring" ? ("available" as const) : row.state,
        }));
      }
      return [...undos.entries()]
        .filter(([, entry]) => entry.actorId === actorId)
        .sort(([, left], [, right]) => right.at.localeCompare(left.at))
        .slice(0, 20)
        .map(([undoId, entry]) => ({
          behaviour: "allow" as const,
          allowedWithUndo: { undoId, label: entry.label },
          ...(entry.threadId ? { threadId: entry.threadId } : {}),
          botId: entry.botId,
          at: entry.at,
          state:
            entry.state === "restoring" ? ("available" as const) : entry.state,
        }));
    },

    /**
     * Put one Auto deletion back where it was (#627). A restarted server has the paths in the
     * store; the desktop receives them with the restore, so it does not depend on its own memory.
     * A second answer, or a file that is no longer in the Trash, is refused with a clear sentence.
     */
    async undo(actorId: string, undoId: string): Promise<{ restored: true }> {
      if (options.undoStore) {
        const row = await options.undoStore.get(actorId, undoId);
        if (!row)
          throw new HostAccessRefusedError(
            "This change could not be found. It may be from an older session.",
          );
        if (row.state === "restored")
          throw new HostAccessRefusedError("This change was already put back.");
        if (row.state === "restoring")
          throw new HostAccessRefusedError(
            "This change is already being put back.",
          );
        if (row.state === "gone")
          throw new HostAccessRefusedError(
            "That file is no longer in the Trash, so it cannot be put back.",
          );
        if (row.files.length === 0)
          throw new HostAccessRefusedError(
            "This change did not record where the files went, so it cannot be put back.",
          );
        requireConnected(actorId);
        await options.undoStore.setState(actorId, undoId, "restoring");
        try {
          await enqueue<unknown>({
            operationId: randomUUID(),
            kind: "restore",
            botId: row.botId,
            actorId,
            undoId,
            undoFiles: row.files,
          });
          await options.undoStore.setState(actorId, undoId, "restored");
          return { restored: true };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          // The desktop says the item is no longer in the Trash; the entry is spent, not retryable.
          await options.undoStore.setState(
            actorId,
            undoId,
            /Lixeira|Trash/i.test(message) ? "gone" : "available",
          );
          throw error instanceof HostAccessRefusedError
            ? error
            : new HostAccessRefusedError(message);
        }
      }
      const entry = undos.get(undoId);
      if (!entry || entry.actorId !== actorId)
        throw new HostAccessRefusedError(
          "This change could not be found. It may be from an older session.",
        );
      if (entry.state === "restored")
        throw new HostAccessRefusedError("This change was already put back.");
      if (entry.state === "restoring")
        throw new HostAccessRefusedError(
          "This change is already being put back.",
        );
      if (entry.state === "gone")
        throw new HostAccessRefusedError(
          "That file is no longer in the Trash, so it cannot be put back.",
        );
      requireConnected(actorId);
      entry.state = "restoring";
      try {
        await enqueue<unknown>({
          operationId: randomUUID(),
          kind: "restore",
          botId: entry.botId,
          actorId,
          grantId: entry.grantId,
          undoId,
        });
        entry.state = "restored";
        return { restored: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // The desktop says the item is no longer in the Trash; the entry is spent, not retryable.
        entry.state = /Lixeira|Trash/i.test(message) ? "gone" : "available";
        throw error instanceof HostAccessRefusedError
          ? error
          : new HostAccessRefusedError(message);
      }
    },

    /**
     * Wait until an operation is queued (`notifyDesktopWaiters`), the wait is over, or the client
     * that asked hangs up (#2663). Resolves either way: the caller asks the queue again.
     */
    waitForDesktopChange(
      timeoutMs: number,
      signal?: AbortSignal,
    ): Promise<void> {
      return new Promise((resolve) => {
        let done = false;
        let timer: TimerHandle;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          desktopWaiters.delete(finish);
          signal?.removeEventListener("abort", finish);
          resolve();
        };
        timer = setTimeout(finish, Math.max(0, timeoutMs));
        desktopWaiters.add(finish);
        if (signal?.aborted) {
          finish();
          return;
        }
        signal?.addEventListener("abort", finish, { once: true });
      });
    },

    nextDesktopOperation(
      /** The member whose desktop is asking; absent for the installation's local worker. */
      actorId?: string,
      /** The features the desktop repeats on every poll; absent keeps the last announcement. */
      features?: readonly HostAccessFeature[],
    ): HostAccessDesktopPollResponse | null {
      expireDesktopLeaseIfNeeded();
      if (features) {
        desktopFeatures.set(
          actorId ?? "",
          asHostAccessFeatures([...features]) ?? [],
        );
      }
      const current = now();
      desktopConnectedUntil = current + desktopLeaseMs;
      if (actorId !== undefined)
        memberConnectedUntil.set(actorId, current + desktopLeaseMs);
      scheduleDesktopLeaseExpiry();
      const available = [...operations.values()].find(
        (state) =>
          !state.settled &&
          (actorId === undefined || state.actorId === actorId) &&
          (state.leasedUntil === null || state.leasedUntil <= current),
      );
      if (!available) return null;
      available.leasedUntil = current + desktopLeaseMs;
      return {
        leaseMs: desktopLeaseMs,
        operations: [{ ...available.operation }],
        ...(desktopFeatures.has(actorId ?? "")
          ? { features: desktopFeatures.get(actorId ?? "") ?? [] }
          : {}),
      };
    },

    /** What this desktop announced, for the tools and for a poll with nothing queued. */
    featuresFor(actorId?: string): HostAccessFeature[] {
      const announced = desktopFeatures.get(actorId ?? "");
      return announced ? [...announced] : [];
    },

    /**
     * One live operation, for the per-operation door that hands a person's GitHub token to the
     * approved command (#570).
     *
     * AN OPERATION IN THIS MAP HAS ALREADY PASSED THE GATE: `callHost` enqueues only after the
     * approval answered, so naming this id is the same proof of approval the desktop's poll is.
     * Settled, expired and another member's operations answer nothing; the caller never learns
     * which of the three it was. The desktop lease is not consulted here: this call must not be
     * what ends a run whose approval outlived a poll.
     */
    desktopOperationFor(
      operationId: string,
      /** The member whose desktop asks; absent for the installation's local worker. */
      actorId?: string,
    ): {
      kind: HostAccessOperationKind;
      actorId: string;
      botId: string;
      githubAccess?: "attached" | "remote" | "separate";
      githubRemote?: string;
    } | null {
      const state = operations.get(operationId);
      if (!state || state.settled) return null;
      if (state.expiresAt !== null && state.expiresAt <= now()) return null;
      if (actorId !== undefined && state.actorId !== actorId) return null;
      return {
        kind: state.operation.kind,
        actorId: state.actorId,
        botId: state.botId,
        ...(state.operation.githubAccess
          ? { githubAccess: state.operation.githubAccess }
          : {}),
        ...(state.operation.githubRemote
          ? { githubRemote: state.operation.githubRemote }
          : {}),
      };
    },

    resolveDesktopOperation(
      result: HostAccessDesktopResult,
      /** The member whose desktop answered; absent for the installation's local worker. */
      actorId?: string,
    ) {
      expireDesktopLeaseIfNeeded();
      const state = operations.get(result.operationId);
      if (!state || state.settled) return;
      if (actorId !== undefined && state.actorId !== actorId) {
        throw new HostAccessRefusedError(
          "That operation belongs to another person's computer.",
        );
      }
      state.settled = true;
      if (state.expiryTimer) clearTimeout(state.expiryTimer);
      operations.delete(result.operationId);
      if (!result.ok) {
        state.reject(
          new HostAccessRefusedError(
            result.error ?? "The native host operation failed.",
          ),
        );
        return;
      }
      if (state.operation.kind === "choose_folder") {
        if (!result.grant) {
          state.reject(
            new HostAccessRefusedError(
              "The native host did not return a folder grant.",
            ),
          );
          return;
        }
        const grant: HostAccessGrant = {
          id: result.grant.grantId,
          botId: state.botId,
          actorId: state.actorId,
          displayName: result.grant.displayName,
          ...(result.grant.root ? { root: result.grant.root } : {}),
          revoked: false,
        };
        grants.set(grant.id, grant);
        state.resolve(publicGrant(grant));
        return;
      }
      state.resolve(result.result ?? {});
    },

    /** Ends a folder grant, and answers with it, so the trail can name the Bot and the folder. */
    revokeGrant(grantId: string, actorId: string): HostAccessGrant {
      expireDesktopLeaseIfNeeded();
      const grant = grants.get(grantId);
      if (!grant || grant.actorId !== actorId) {
        throw new HostAccessRefusedError(
          "That folder grant is not available to revoke.",
        );
      }
      grant.revoked = true;
      backgroundRegistry.forgetForGrant(grantId);
      const affected = [...operations.values()].filter(
        (state) =>
          state.grantId === grantId && state.operation.kind !== "cancel",
      );
      for (const state of affected) {
        failOperation(
          state,
          "That folder grant was revoked before the operation finished.",
        );
      }
      queueGrantCancel(grant);
      return publicGrant(grant);
    },

    /**
     * An admin ending a member's grant. The admin is not the owner, so this is separate from
     * `revokeGrant` and never takes an actor id from the caller: the broker names the member.
     * Returns undefined when the grant is not live on this replica; the registry is still updated
     * by the caller, and the next restore refuses the revoked id.
     */
    revokeGrantAsAdmin(grantId: string): HostAccessGrant | undefined {
      expireDesktopLeaseIfNeeded();
      const grant = grants.get(grantId);
      if (!grant) return undefined;
      grant.revoked = true;
      backgroundRegistry.forgetForGrant(grantId);
      const affected = [...operations.values()].filter(
        (state) =>
          state.grantId === grantId && state.operation.kind !== "cancel",
      );
      for (const state of affected) {
        failOperation(
          state,
          "That folder grant was revoked by an administrator.",
        );
      }
      queueGrantCancel(grant);
      return publicGrant(grant);
    },

    /** Every live grant this replica holds, for the admin's path overlay. */
    allGrants(): HostAccessGrant[] {
      expireDesktopLeaseIfNeeded();
      return [...grants.values()].map(publicGrant);
    },

    stop(actorId: string) {
      expireDesktopLeaseIfNeeded();
      for (const grant of grants.values()) {
        if (grant.actorId === actorId) grant.revoked = true;
      }
      backgroundRegistry.forgetForActor(actorId);
      const affected = [...operations.values()].filter(
        (state) =>
          state.actorId === actorId &&
          state.operation.kind !== "cancel" &&
          state.operation.kind !== "stop",
      );
      for (const state of affected) {
        failOperation(state, "Host access was stopped.");
      }
      queueStopFor(actorId);
    },

    /** Whether the member's own desktop is polling (company mode), not merely any desktop. */
    connectedForActor(actorId: string): boolean {
      expireDesktopLeaseIfNeeded();
      const until = memberConnectedUntil.get(actorId);
      return until !== undefined && until > now();
    },

    statusFor(actorId: string): HostAccessStatus {
      expireDesktopLeaseIfNeeded();
      return {
        grants: [...grants.values()]
          .filter((grant) => grant.actorId === actorId)
          .map(publicGrant),
        pending: pendingOperations(actorId),
        connected:
          desktopConnectedUntil !== null && desktopConnectedUntil > now(),
      };
    },
  };
}
