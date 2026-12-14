import { randomUUID } from "node:crypto";
import {
  DECLINED_BY_PERSON,
  NO_FOLDERS_ADMIN,
  NO_FOLDERS_PERSONAL,
} from "@openbot/shared/approval-outcomes";
import { productName } from "@openbot/shared/product-name";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import {
  ApprovalAlreadyAnsweredError,
  ApprovalRefusedError,
} from "../approvals/types";
import {
  type AuditEventType,
  type AuditInitiator,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import { currentEdition } from "../edition";
import { REFUSAL_MARKER } from "../plugins/tools";
import { type HostAccessBroker, HostAccessRefusedError } from "./broker";
import { resolveHostPath } from "./paths";
import type { HostAccessFeature } from "./schema";

const empty = z.object({});

const grantPath = z.object({
  grantId: z.string().min(1).optional(),
  path: z.string().optional(),
});

const readFile = z.object({
  grantId: z.string().min(1).optional(),
  path: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
  lineCount: z.number().int().min(1).max(2000).optional(),
});

const writeFile = z.object({
  grantId: z.string().min(1).optional(),
  path: z.string().min(1),
  content: z.string(),
});

const editFile = z.object({
  grantId: z.string().min(1).optional(),
  path: z.string().min(1),
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
});

const runCommand = z.object({
  grantId: z.string().min(1).optional(),
  path: z.string().optional(),
  command: z.string().min(1),
  writable: z.boolean().optional(),
  timeoutMs: z.number().int().min(1).max(540_000).optional(),
  background: z.boolean().optional(),
  /** Ask the person for permission to act outside the granted folder, with the reason. */
  escalate: z.object({ reason: z.string().min(1).max(500) }).optional(),
});

const commandStatus = z.object({
  processId: z.string().min(1),
  grantId: z.string().min(1).optional(),
  waitMs: z.number().int().min(0).max(30_000).optional(),
});

const commandStop = z.object({
  processId: z.string().min(1),
  grantId: z.string().min(1).optional(),
});

function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  return JSON.stringify(result ?? {});
}

/**
 * The native protection's own refusal, which arrives as command output rather than a card. The
 * model sees only the shell error and often stops; the extra line tells it the one supported next
 * step (escalate, which asks the person) without changing the decision.
 */
export function nativeSandboxDenialHint(value: unknown): string | null {
  const text = resultText(value);
  const denied =
    /operation not permitted/i.test(text) ||
    /access is denied/i.test(text) ||
    /acesso negado/i.test(text);
  if (!denied || /escalate/i.test(text)) return null;
  return 'The native protection denied a path outside the granted folder. To do that, call host_run_command again with escalate: { reason: "why" }; that is the only case that asks the person.';
}

/**
 * What the desktop answers when the person presses Deny on its own dialog (`DECLINED_EN` and
 * `DECLINED_PT` in `desktop_host_access.rs`). The sentence it used before is kept, for a desktop older than this
 * server. Exported for the test that holds the two sides together.
 */
export const DENIED_ON_DESKTOP: ReadonlySet<string> = new Set([
  "Declined in Turno.",
  "Recusado no Turno.",
  `Declined in ${productName()} Desktop.`,
  "The local owner denied this operation.",
]);

type Outcome = "allowed" | "refused" | "failed" | "stopped";

/**
 * A folder action is an action on a computer, this one, and is recorded as one: the same event
 * types and payload a cloud computer's actions have, under the `host/` names Activity, Approvals and
 * Action Recording already read (`host/read_file` reads "Read a file"). Recorded as
 * `configuration.changed`, every file a Bot read and every command it ran read "Change a setting",
 * started by a person, and a person's Deny was missing from Blocked.
 */
const EVENT_FOR: Record<Outcome, AuditEventType> = {
  allowed: "computer.action_allowed",
  refused: "computer.action_refused",
  failed: "computer.action_failed",
  stopped: "computer.action_stopped",
};

type HostAudit = {
  auditStore?: AuditStore;
  initiator?: AuditInitiator;
  actorId: string;
  botId: string;
  operation: string;
  grantId?: string;
  /** The folder by the name Settings > Computer shows, never only the grant's id. */
  folder?: string;
  /** The file, relative to the folder granted. Never its contents. */
  file?: string;
  /** The command, in full, as a computer's is. Never its output. */
  command?: string;
  /** Why the server's classifier called this command destructive, when it did. */
  destructiveReason?: string;
};

async function auditHostAccess(
  options: HostAudit,
  input: {
    outcome: Outcome;
    /** One id for the row written as the action went to the desktop and the one that ends it. */
    attempt?: string;
    reason?: string;
  },
) {
  if (!options.auditStore) return;
  const reason = input.reason?.slice(0, 240);
  await recordAuditEvent(options.auditStore, {
    eventType: EVENT_FOR[input.outcome],
    targetType: "host_access",
    ...(options.grantId ? { targetId: options.grantId } : {}),
    actorUserId: options.actorId,
    ...(options.initiator ? { initiator: options.initiator } : {}),
    payload: {
      action: `host/${options.operation}`,
      bot: options.botId,
      actor: options.actorId,
      ...(options.grantId ? { grant: options.grantId } : {}),
      ...(options.folder ? { folder: options.folder } : {}),
      ...(options.file ? { file: options.file } : {}),
      ...(options.command ? { command: options.command } : {}),
      ...(options.destructiveReason
        ? { destructiveReason: options.destructiveReason }
        : {}),
      ...(input.attempt ? { attempt: input.attempt } : {}),
      // A person's Deny, on the desktop or in the conversation, reads as theirs.
      ...(input.outcome === "refused" &&
      ((input.reason !== undefined && DENIED_ON_DESKTOP.has(input.reason)) ||
        input.reason === DECLINED_BY_PERSON)
        ? { refusal: "person_declined" }
        : {}),
      ...(input.outcome === "refused" && reason ? { reason } : {}),
      ...((input.outcome === "failed" || input.outcome === "stopped") && reason
        ? { failure: reason }
        : {}),
    },
  });
}

/**
 * Runs one folder action and records it: a row as it goes to the desktop, after every check has
 * passed, and a second with the same `attempt` only when the desktop refused it, it failed or it was
 * stopped. A refusal before it reached the desktop is one refused row. A turn that stops to ask the
 * person writes nothing until it is answered.
 */
async function answer(
  audit: HostAudit,
  run: (hooks: {
    onDispatch: () => Promise<void>;
    onDestructive: (reason: string) => void;
  }) => Promise<unknown>,
): Promise<string> {
  let attempt: string | undefined;
  try {
    const result = await run({
      onDispatch: () => {
        attempt = randomUUID();
        return auditHostAccess(audit, { outcome: "allowed", attempt });
      },
      onDestructive: (reason) => {
        audit.destructiveReason = reason;
      },
    });
    return resultText(result);
  } catch (error) {
    if (error instanceof HeadlessToolSuspension) throw error;
    const reason =
      error instanceof Error ? error.message : "That host operation failed.";
    // Answered already, as it was then. Nothing new was turned away, so nothing new is recorded.
    if (!(error instanceof ApprovalAlreadyAnsweredError))
      await auditHostAccess(audit, {
        outcome:
          error instanceof HostAccessRefusedError
            ? reason.toLowerCase().includes("stop")
              ? "stopped"
              : "refused"
            : error instanceof ApprovalRefusedError
              ? "refused"
              : "failed",
        ...(attempt ? { attempt } : {}),
        reason,
      });
    if (error instanceof HostAccessRefusedError) {
      return `${REFUSAL_MARKER} ${error.message}`;
    }
    return `That host operation could not be completed: ${reason}`;
  }
}

/**
 * Turn a path the server refuses into the same refusal card the broker's own refusals use, with an
 * audit row that names the operation but not the attempted absolute path (#206).
 */
function refusedBeforeDesktop(
  audit: HostAudit,
  error: unknown,
): Promise<string> {
  return answer(audit, async () => {
    throw error;
  });
}

/**
 * What "Check your folders" answers when this Bot has no folder: shown on the step as it is, and
 * read by the model, which repeats it. The desktop app keeps the folders a person allowed and hands them back
 * when it opens (#577), so only a Bot that was never given one, or lost it, lands here. Found on Windows: "No host folders are granted to this Bot." read as jargon, and
 * the model, given no next step, told the person "an administrator can restore the folder grant",
 * when in the personal edition (the one OpenBot Desktop runs) nobody but the person chooses a folder.
 */
export function noFolders(): string {
  return currentEdition() === "personal"
    ? NO_FOLDERS_PERSONAL
    : NO_FOLDERS_ADMIN;
}

/**
 * The command's line with the system and shell the desktop announced (#642). A desktop that
 * announced neither keeps the exact description it had; one that named only the system, or only
 * the shell, gets just that half. The card and the approvals are unchanged.
 */
export function runCommandDescription(
  features: ReadonlySet<HostAccessFeature>,
): string {
  const system = features.has("os.windows")
    ? "Windows"
    : features.has("os.macos")
      ? "macOS"
      : null;
  const shell = features.has("shell.powershell")
    ? "PowerShell"
    : features.has("shell.bash")
      ? "Git Bash"
      : features.has("shell.zsh")
        ? "zsh"
        : null;
  const where =
    system && shell
      ? `Commands run natively on ${system} in ${shell}, with the person's own tools.`
      : system
        ? `Commands run natively on ${system}.`
        : shell
          ? `Commands run natively in ${shell}.`
          : "";
  if (!where)
    return "Request a shell command in the sandbox for a granted host folder. The folder is the working directory; use a path returned by host_list_folders (absolute) or a path relative to it. The sandbox has internet access, so git fetch/push, package installs and gh work as they do on this computer. On macOS and Linux, when the folder is under /Users, /Volumes, /private, /home, /mnt, /media or /srv, the same folder is also mounted at its real path inside the sandbox, so commands may name that path; otherwise only /approved names it. Use the absolute path host_list_folders returned, not ~: the sandbox has a home of its own. Read-only commands run directly. Set writable true for any command that changes the folder or a remote, including git commit, git push and package installs: the first write in a conversation asks, and destructive commands always ask.";
  return [
    `Request a shell command in a granted host folder. ${where}`,
    "The folder is the working directory; use a path returned by host_list_folders (absolute) or a path relative to it.",
    "The host has internet access, so git fetch/push, package installs and gh work as they do on this computer.",
    "Paths are those of the person's computer, not the Bot's workspace. Use the absolute path host_list_folders returned, not ~.",
    "Read-only commands run directly. Set writable true for any command that changes the folder or a remote, including git commit, git push and package installs: the first write in a conversation asks, and destructive commands always ask.",
    "In the automatic mode with native protection, commands inside the folder run without a card and anything outside is denied by the system. To work outside the folder, call again with escalate and a short reason: that is the only case that asks the person.",
  ].join(" ");
}

export function hostAccessTools(options: {
  broker: HostAccessBroker;
  botId: string;
  actorId: string;
  auditStore?: AuditStore;
  initiator?: AuditInitiator;
  /** Full access is chosen by the server for this run; it never needs the native-denial hint. */
  access?: "workspace" | "full";
}): GrantedTool[] {
  const { broker, botId, actorId } = options;
  const status = broker.statusFor(actorId);
  const grants = status.grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  );
  const features = new Set(broker.featuresFor(actorId));
  /** Background process ids this tool instance started, with their grant. */
  const processes = new Map<string, string>();
  const audit = (
    operation: string,
    grantId?: string,
    target: { file?: string; command?: string } = {},
  ): HostAudit => ({
    auditStore: options.auditStore,
    initiator: options.initiator,
    actorId,
    botId,
    operation,
    ...(grantId ? { grantId } : {}),
    ...(() => {
      const folder = grants.find((grant) => grant.id === grantId)?.displayName;
      return folder ? { folder } : {};
    })(),
    // The folder itself is no file to name.
    ...(target.file && target.file !== "." ? { file: target.file } : {}),
    ...(target.command ? { command: target.command } : {}),
  });

  const tools: GrantedTool[] = [
    {
      name: "host_list_folders",
      ref: "host-access/list_folders",
      description:
        "List the host folders this person has explicitly granted to this Bot, with the grantId and the real path to use with host file and command tools. Use these tools for a folder on the person's computer; computer_* only sees the Bot's own workspace.",
      parameters: empty,
      execute: async () => {
        if (grants.length === 0) {
          const reason = noFolders();
          await auditHostAccess(audit("list_folders"), {
            outcome: "refused",
            reason,
          });
          return `${REFUSAL_MARKER} ${reason}`;
        }
        await auditHostAccess(audit("list_folders"), { outcome: "allowed" });
        return JSON.stringify({
          connected: status.connected,
          folders: grants.map((grant) => ({
            grantId: grant.id,
            displayName: grant.displayName,
            // The path the desktop itself holds. Absent from an older desktop (#206).
            ...(grant.root ? { path: grant.root } : {}),
          })),
        });
      },
    },
  ];

  if (!status.connected || grants.length === 0) return tools;

  tools.push(
    {
      name: "host_list_files",
      ref: "host-access/list_files",
      description:
        "List files in a host folder this person granted to this Bot. First call host_list_folders for grantId and path. The path may be the absolute folder path it returned, or a path relative to that folder.",
      parameters: grantPath,
      execute: async (args) => {
        const parsed = grantPath.parse(args ?? {});
        let resolved: ReturnType<typeof resolveHostPath>;
        try {
          resolved = resolveHostPath({
            grants,
            path: parsed.path,
            ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
            defaultPath: ".",
          });
        } catch (error) {
          if (error instanceof HostAccessRefusedError)
            return refusedBeforeDesktop(audit("list_files"), error);
          throw error;
        }
        return answer(
          audit("list_files", resolved.grantId, {
            file: resolved.relativePath,
          }),
          (hooks) =>
            broker.callHost(
              {
                kind: "list_files",
                botId,
                actorId,
                grantId: resolved.grantId,
                relativePath: resolved.relativePath,
              },
              hooks,
            ),
        );
      },
    },
    {
      name: "host_read_file",
      ref: "host-access/read_file",
      description:
        "Read one file from a granted host folder. Pass the absolute path inside a folder host_list_folders named, or a path relative to that folder; the server refuses a path outside every approved folder. With a new desktop, startLine and lineCount read a range (at most 2000 lines); without a range a large file returns its beginning plus a notice.",
      parameters: readFile,
      execute: async (args) => {
        const parsed = readFile.parse(args ?? {});
        let resolved: ReturnType<typeof resolveHostPath>;
        try {
          resolved = resolveHostPath({
            grants,
            path: parsed.path,
            ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
            required: true,
          });
        } catch (error) {
          if (error instanceof HostAccessRefusedError)
            return refusedBeforeDesktop(audit("read_file"), error);
          throw error;
        }
        return answer(
          audit("read_file", resolved.grantId, { file: resolved.relativePath }),
          (hooks) =>
            broker.callHost(
              {
                kind: "read_file",
                botId,
                actorId,
                grantId: resolved.grantId,
                relativePath: resolved.relativePath,
                ...(features.has("read_file.range") &&
                parsed.startLine !== undefined
                  ? { startLine: parsed.startLine }
                  : {}),
                ...(features.has("read_file.range") &&
                parsed.lineCount !== undefined
                  ? { lineCount: parsed.lineCount }
                  : {}),
              },
              hooks,
            ),
        );
      },
    },
    {
      name: "host_write_file",
      ref: "host-access/write_file",
      description:
        "Request a file write in a granted host folder. Pass the absolute path inside a folder host_list_folders named, or a path relative to it. The first write in a conversation asks the owner once; later writes in that conversation do not ask again. The native app backs up the original and refuses unless the owner approves this operation.",
      parameters: writeFile,
      execute: async (args) => {
        const parsed = writeFile.parse(args ?? {});
        let resolved: ReturnType<typeof resolveHostPath>;
        try {
          resolved = resolveHostPath({
            grants,
            path: parsed.path,
            ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
            required: true,
          });
        } catch (error) {
          if (error instanceof HostAccessRefusedError)
            return refusedBeforeDesktop(audit("write_file"), error);
          throw error;
        }
        return answer(
          audit("write_file", resolved.grantId, {
            file: resolved.relativePath,
          }),
          (hooks) =>
            broker.callHost(
              {
                kind: "write_file",
                botId,
                actorId,
                grantId: resolved.grantId,
                relativePath: resolved.relativePath,
                content: parsed.content,
              },
              hooks,
            ),
        );
      },
    },
    {
      name: "host_run_command",
      ref: "host-access/run_command",
      description: runCommandDescription(features),
      parameters: runCommand,
      execute: async (args) => {
        const parsed = runCommand.parse(args ?? {});
        let resolved: ReturnType<typeof resolveHostPath>;
        try {
          resolved = resolveHostPath({
            grants,
            path: parsed.path,
            ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
            defaultPath: ".",
          });
        } catch (error) {
          if (error instanceof HostAccessRefusedError)
            return refusedBeforeDesktop(audit("run_command"), error);
          throw error;
        }
        if (
          parsed.background === true &&
          broker.backgroundProcessesFor(botId, actorId).length >= 8
        )
          return `${REFUSAL_MARKER} At most eight commands may run in the background at once for this Bot.`;
        const result = await answer(
          audit("run_command", resolved.grantId, { command: parsed.command }),
          (hooks) =>
            broker.callHost(
              {
                kind: "run_command",
                botId,
                actorId,
                grantId: resolved.grantId,
                relativePath: resolved.relativePath,
                command: parsed.command,
                writable: parsed.writable === true,
                ...(features.has("run_command.timeoutMs") &&
                parsed.timeoutMs !== undefined
                  ? { timeoutMs: parsed.timeoutMs }
                  : {}),
                ...(features.has("run_command.background") &&
                parsed.background === true
                  ? { background: true }
                  : {}),
                ...(parsed.escalate ? { escalate: parsed.escalate } : {}),
              },
              hooks,
            ),
        );
        const denialHint =
          options.access === "full" || parsed.escalate
            ? null
            : nativeSandboxDenialHint(result);
        try {
          const parsedResult = JSON.parse(result) as {
            processId?: unknown;
            movedToBackground?: unknown;
            pid?: unknown;
            output?: unknown;
          };
          if (
            typeof parsedResult.processId === "string" &&
            (parsed.background === true ||
              parsedResult.movedToBackground === true)
          ) {
            broker.rememberBackgroundProcess({
              processId: parsedResult.processId,
              botId,
              actorId,
              grantId: resolved.grantId,
              ...(typeof parsedResult.pid === "number"
                ? { pid: parsedResult.pid }
                : {}),
              command: parsed.command,
              ...(typeof parsedResult.output === "string"
                ? { output: parsedResult.output }
                : {}),
            });
          }
        } catch {
          // A desktop that did not answer a processId simply cannot be followed up.
        }
        return denialHint ? `${resultText(result)}\n\n${denialHint}` : result;
      },
    },
  );

  if (features.has("edit_file")) {
    tools.push({
      name: "host_edit_file",
      ref: "host-access/edit_file",
      description:
        "Replace an exact piece of text in a file in a granted host folder. oldText must exist and be unique unless replaceAll is true; the native app backs the file up and asks exactly as it does for a whole-file write. Use host_read_file first to see the exact text, including indentation.",
      parameters: editFile,
      execute: async (args) => {
        const parsed = editFile.parse(args ?? {});
        let resolved: ReturnType<typeof resolveHostPath>;
        try {
          resolved = resolveHostPath({
            grants,
            path: parsed.path,
            ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
            required: true,
          });
        } catch (error) {
          if (error instanceof HostAccessRefusedError)
            return refusedBeforeDesktop(audit("edit_file"), error);
          throw error;
        }
        return answer(
          audit("edit_file", resolved.grantId, {
            file: resolved.relativePath,
          }),
          (hooks) =>
            broker.callHost(
              {
                kind: "edit_file",
                botId,
                actorId,
                grantId: resolved.grantId,
                relativePath: resolved.relativePath,
                oldText: parsed.oldText,
                newText: parsed.newText,
                ...(parsed.replaceAll === true ? { replaceAll: true } : {}),
              },
              hooks,
            ),
        );
      },
    });
  }

  if (features.has("command_status")) {
    tools.push({
      name: "host_command_status",
      ref: "host-access/command_status",
      description:
        "Read the last 32 KiB of output and the running/exit state of a command this Bot started in the background.",
      parameters: commandStatus,
      execute: async (args) => {
        const parsed = commandStatus.parse(args ?? {});
        const resolved = broker.backgroundProcessFor({
          processId: parsed.processId,
          botId,
          actorId,
          ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
        });
        if (!resolved)
          return `${REFUSAL_MARKER} That process is not one this Bot started.`;
        const result = await answer(
          audit("command_status", resolved.grantId),
          (hooks) =>
            broker.callHost(
              {
                kind: "command_status",
                botId,
                actorId,
                grantId: resolved.grantId,
                processId: parsed.processId,
                ...(parsed.waitMs !== undefined
                  ? { waitMs: parsed.waitMs }
                  : {}),
              },
              hooks,
            ),
        );
        try {
          const state = JSON.parse(result) as { running?: unknown };
          if (state.running === false)
            broker.forgetBackgroundProcess(parsed.processId);
        } catch {
          // A sentence from an older desktop: keep the id until Stop.
        }
        return result;
      },
    });
  }

  if (features.has("command_stop")) {
    tools.push({
      name: "host_command_stop",
      ref: "host-access/command_stop",
      description: "Stop a command this Bot started in the background.",
      parameters: commandStop,
      execute: async (args) => {
        const parsed = commandStop.parse(args ?? {});
        const resolved = broker.backgroundProcessFor({
          processId: parsed.processId,
          botId,
          actorId,
          ...(parsed.grantId ? { grantId: parsed.grantId } : {}),
        });
        if (!resolved)
          return `${REFUSAL_MARKER} That process is not one this Bot started.`;
        const result = await answer(
          audit("command_stop", resolved.grantId),
          (hooks) =>
            broker.callHost(
              {
                kind: "command_stop",
                botId,
                actorId,
                grantId: resolved.grantId,
                processId: parsed.processId,
              },
              hooks,
            ),
        );
        broker.forgetBackgroundProcess(parsed.processId);
        return result;
      },
    });
  }

  return tools.map((tool) => ({ ...tool, initiator: options.initiator }));
}
