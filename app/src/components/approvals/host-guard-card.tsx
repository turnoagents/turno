import {
  IconAlertTriangle,
  IconBox,
  IconChevronRight,
  IconCircleCheck,
  IconCircleX,
  IconDisc,
  IconFile,
  IconFolder,
  IconFolderOff,
  IconInfoCircle,
  IconLock,
  IconPackage,
  IconServer2,
  IconTerminal2,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { HostGuard } from "@/lib/approvals";
import { desktopShell } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";
import { ApprovalReason } from "./approval-reason";

/**
 * The approval card for an action on the person's computer (#147, #579).
 *
 * One frame for both kinds the conversation draws: a destructive command the server classified
 * (`HostGuard`) and a file write or a command in a granted folder. The header names the agent and
 * the verb, the object block names the target and its folder, and the consequence row says what
 * happens to it — a Trash promise only when the desktop promised one.
 *
 * The answers are the verb itself ("Delete", "Allow"), and a dangerous deletion uses the filled
 * destructive button while the safe answer stays outlined. Enter never confirms a dangerous card.
 * Once answered the card folds into one line: "✓ Deleted · turno-qa-manha", with the agent at the
 * right, so a conversation that asked ten things does not stay ten cards tall.
 */

type ObjectKind =
  | "folder"
  | "file"
  | "terminal"
  | "app"
  | "disk"
  | "volumes"
  | "server";
type ConsequenceTone = "success" | "danger" | "info" | "read";

const OBJECT_ICON: Record<ObjectKind, typeof IconFile> = {
  folder: IconFolder,
  file: IconFile,
  terminal: IconTerminal2,
  app: IconPackage,
  disk: IconDisc,
  volumes: IconBox,
  server: IconServer2,
};

const CONSEQUENCE_CLASS: Record<ConsequenceTone, string> = {
  success: "bg-(--tint-success)",
  danger: "bg-(--tint-danger)",
  info: "bg-(--bg-muted)",
  read: "bg-(--tint-success)",
};

const CONSEQUENCE_ICON: Record<ConsequenceTone, typeof IconFile> = {
  success: IconTrash,
  danger: IconAlertTriangle,
  info: IconInfoCircle,
  read: IconInfoCircle,
};

const CONSEQUENCE_ICON_CLASS: Record<ConsequenceTone, string> = {
  success: "text-(--status-online)",
  danger: "text-(--status-danger)",
  info: "text-(--text-muted)",
  read: "text-(--status-online)",
};

/** The words the header uses for one action: "wants to delete a folder". */
export type HostApprovalAction = {
  objectKind: ObjectKind;
  objectName: string;
  objectDetail?: string;
  consequence: { tone: ConsequenceTone; text: string };
  outside?: boolean;
  command?: string;
  /** The dangerous ones: red stripe, command open, Enter never confirms. */
  danger: boolean;
  /** The filled red answer ("Delete", "Uninstall"), even when a Trash makes it reversible. */
  destructive: boolean;
  verb: string;
  noun: string;
  approveLabel: string;
  /** The one-time answer's own words ("Allow", "Accept the new key and run"), when not "Allow once". */
  approveOnceLabel?: string;
  /** The command is always shown in full, with its line count and Copy (#815: nothing hidden). */
  fullCommand?: boolean;
};

function useAgentName(agentId: string | undefined) {
  const { data } = useQuery({ ...agentListQueryOptions(), enabled: !!agentId });
  return data?.find((agent) => agent.id === agentId)?.name;
}

/** The collapsed line after a decision: "✓ Deleted · turno-qa-manha", agent at the right. */
export function AnsweredCard({
  agentName,
  answer,
  objectName,
}: {
  agentName: string;
  answer: { label: string; tone: "positive" | "negative" };
  objectName: string;
}) {
  const Icon = answer.tone === "negative" ? IconCircleX : IconCircleCheck;
  return (
    <figure
      className="my-2 flex w-full max-w-2xl items-center gap-2 rounded-xl border border-(--border-default) bg-(--bg-surface) px-3 py-2"
      data-slot="host-guard-card"
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "size-4 shrink-0",
          answer.tone === "negative"
            ? "text-(--status-danger)"
            : "text-(--text-muted)",
        )}
        stroke={1.75}
      />
      <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-(--text-muted)">
        {answer.label} · {objectName}
      </p>
      <span className="shrink-0 text-xs text-(--text-faint)">{agentName}</span>
    </figure>
  );
}

export function HostApprovalCard({
  action,
  agentId,
  answer,
  blocked = false,
  blockedReason,
  reason,
  conversationGrant = false,
  submitting = false,
  error = null,
  onApprove,
  onAllowConversation,
  onDecline,
}: {
  action: HostApprovalAction;
  agentId?: string;
  answer?: { label: string; tone: "positive" | "negative" };
  blocked?: boolean;
  blockedReason?: string;
  /** Why the gate asked, from the verdict (#625). Never assembled here. */
  reason?: string;
  /** Whether "Allow for this conversation" may be offered (#625). */
  conversationGrant?: boolean;
  submitting?: boolean;
  error?: string | null;
  onApprove: () => void;
  onAllowConversation?: () => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  const agentName = useAgentName(agentId) ?? t("The agent");
  const hintId = useId();
  const commandId = useId();
  const [hintOpen, setHintOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(action.danger);
  // A new request on the same card starts with the command where its danger says it should.
  useEffect(() => setCommandOpen(action.danger), [action.danger]);
  const ObjectIcon = OBJECT_ICON[action.objectKind];
  const ConsequenceIcon = CONSEQUENCE_ICON[action.consequence.tone];
  const title = blocked
    ? t("{{agent}} tried to {{verb}} {{noun}}", {
        agent: agentName,
        verb: action.verb,
        noun: action.noun,
      })
    : t("{{agent}} wants to {{verb}} {{noun}}", {
        agent: agentName,
        verb: action.verb,
        noun: action.noun,
      });

  if (answer && !blocked)
    return (
      <AnsweredCard
        agentName={agentName}
        answer={answer}
        objectName={action.objectName}
      />
    );

  return (
    <figure
      className="my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-(--border-default) bg-(--bg-surface)"
      data-slot="host-guard-card"
    >
      <div className="flex items-start">
        {/* The 3 px state stripe: amber while it waits, red on the dangerous, grey when blocked. */}
        <div
          aria-hidden="true"
          className={cn(
            "w-[3px] shrink-0 self-stretch",
            blocked
              ? "bg-(--border-strong)"
              : action.danger
                ? "bg-(--status-danger)"
                : "bg-(--status-away)",
          )}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 max-sm:p-3">
          <div className="flex items-center justify-between gap-3 max-sm:flex-col max-sm:items-start max-sm:gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {agentId ? (
                <span className="flex size-5 shrink-0 items-center justify-center">
                  <ChannelAvatar participantIds={[agentId]} size={20} />
                </span>
              ) : null}
              <p className="min-w-0 font-medium text-[14px] text-(--text-strong) leading-5">
                {title}
              </p>
            </div>
            {blocked ? (
              <span className="flex h-5 shrink-0 items-center gap-1 rounded-[4px] bg-(--bg-hover) px-1.5 font-medium text-[11px] text-(--text-default) leading-4 tracking-[0.02em]">
                <IconLock aria-hidden="true" className="size-3" stroke={1.75} />
                {t("Blocked")}
              </span>
            ) : (
              <span className="flex h-5 shrink-0 items-center gap-2 rounded-[4px] bg-(--tint-warning) pr-1.5 pl-2 font-medium text-[11px] text-(--text-warning) leading-4 tracking-[0.02em]">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-(--status-away) motion-safe:animate-pulse"
                />
                {t("Waiting on you")}
              </span>
            )}
          </div>

          <div className="overflow-hidden rounded-lg border border-(--border-default) bg-(--bg-sunken)">
            <div className="flex items-center gap-3 p-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-(--border-default) bg-(--bg-surface) text-(--icon-default)">
                <ObjectIcon
                  aria-hidden="true"
                  className="size-4"
                  stroke={1.75}
                />
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className="truncate font-medium text-[14px] text-(--text-strong) leading-5"
                  title={action.objectName}
                >
                  {action.objectName}
                </p>
                {action.objectDetail ? (
                  <p
                    className={cn(
                      "text-xs text-(--text-muted) leading-4",
                      // The server's Vault line is a promise about the key: it wraps, never cut.
                      action.objectKind !== "server" && "truncate",
                    )}
                    title={action.objectDetail}
                  >
                    {action.objectDetail}
                  </p>
                ) : null}
              </div>
            </div>
            {blocked ? null : (
              <div
                className={cn(
                  "flex items-start gap-2 border-(--border-default) border-t px-3 py-2 text-[13px] leading-5",
                  CONSEQUENCE_CLASS[action.consequence.tone],
                )}
              >
                <ConsequenceIcon
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    CONSEQUENCE_ICON_CLASS[action.consequence.tone],
                  )}
                  stroke={1.75}
                />
                <p className="min-w-0 flex-1 text-(--text-default)">
                  {(() => {
                    // The Figma frame leads with the first sentence in weight ("Deletes for good.").
                    const text = action.consequence.text;
                    const cut = text.indexOf(". ");
                    if (cut < 0) return text;
                    return (
                      <>
                        <strong className="font-medium">
                          {text.slice(0, cut + 1)}
                        </strong>
                        {text.slice(cut + 1)}
                      </>
                    );
                  })()}
                </p>
              </div>
            )}
          </div>

          {reason && !blocked ? <ApprovalReason text={reason} /> : null}

          {blocked ? (
            <>
              <div className="flex items-start gap-2 rounded-lg border border-(--border-default) bg-(--bg-sunken) px-3 py-2 text-[13px] leading-5">
                <IconLock
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-(--text-muted)"
                  stroke={1.75}
                />
                <p className="min-w-0 flex-1 text-(--text-default)">
                  {blockedReason}
                </p>
              </div>
              <p className="text-xs text-(--text-muted) leading-4">
                {t("The agent was told and won't run it.")}
              </p>
            </>
          ) : null}

          {action.outside && !blocked ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <IconFolderOff
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-(--text-muted)"
                  stroke={1.75}
                />
                <p className="min-w-0 flex-1 text-xs text-(--text-muted) leading-4">
                  {t("Outside the folder you allowed for this agent")}
                </p>
                <button
                  aria-controls={hintId}
                  aria-describedby={hintOpen ? hintId : undefined}
                  aria-expanded={hintOpen}
                  aria-label={t("What does this mean?")}
                  className="grid size-4 shrink-0 place-items-center rounded-full border border-(--text-muted) font-medium text-[10px] text-(--text-muted) leading-none outline-none transition-colors hover:border-(--text-strong) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                  onClick={() => setHintOpen((open) => !open)}
                  type="button"
                >
                  ?
                </button>
              </div>
              {hintOpen ? (
                <p
                  className="rounded-md bg-(--bg-muted) px-2 py-1.5 text-xs text-(--text-muted) leading-4"
                  id={hintId}
                  role="tooltip"
                >
                  {t(
                    "The agent can already work inside the folder you allowed. This request reaches outside it, so it needs your answer.",
                  )}
                </p>
              ) : null}
            </div>
          ) : null}

          {action.command && action.fullCommand && !blocked ? (
            <FullCommand command={action.command} />
          ) : null}

          {action.command && !action.fullCommand && !blocked ? (
            <div className="flex flex-col gap-2">
              <button
                aria-controls={commandId}
                aria-expanded={commandOpen}
                className="flex w-fit items-center gap-1 rounded-sm font-medium text-xs text-(--text-muted) leading-4 outline-none transition-colors hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                onClick={() => setCommandOpen((open) => !open)}
                type="button"
              >
                <IconChevronRight
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 transition-transform duration-200 motion-reduce:transition-none",
                    commandOpen && "rotate-90",
                  )}
                  stroke={2}
                />
                {t("See command")}
              </button>
              {commandOpen ? (
                <pre
                  className="m-0 max-h-60 overflow-auto rounded-lg border border-(--border-default) bg-(--bg-muted) px-3 py-2 font-mono text-xs text-(--text-default) leading-[18px] whitespace-pre-wrap [overflow-wrap:anywhere]"
                  id={commandId}
                >
                  {action.command}
                </pre>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p className="text-(--text-danger) text-sm" role="alert">
              {error}
            </p>
          ) : null}

          {blocked ? null : (
            /*
             * Recusar · Permitir uma vez · Permitir nesta conversa (#625). The conversation answer
             * is the filled one, because it is the one that stops the same question coming back;
             * without it the one-time answer is. On a phone the filled answer comes first and all
             * three take the card's width, as the Figma draws the 390 card.
             */
            <div className="flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse">
              <Button
                className="h-9 text-[13px] max-sm:h-11 max-sm:w-full"
                disabled={submitting}
                onClick={onDecline}
                variant="outline"
              >
                {t("Decline")}
              </Button>
              <Button
                className={cn(
                  "h-9 text-[13px] max-sm:h-11 max-sm:w-full",
                  action.destructive &&
                    "bg-(--status-danger) text-(--text-inverse) hover:bg-(--status-danger)/90 focus-visible:ring-(--status-danger)/30",
                )}
                disabled={submitting}
                onClick={onApprove}
                variant={
                  conversationGrant && !action.destructive
                    ? "outline"
                    : "default"
                }
              >
                {action.approveOnceLabel ?? t("Allow once")}
              </Button>
              {conversationGrant && !action.destructive ? (
                <Button
                  className="h-9 text-[13px] max-sm:h-11 max-sm:w-full"
                  disabled={submitting}
                  onClick={onAllowConversation}
                >
                  {t("Allow for this conversation")}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </figure>
  );
}

/** The destructive command card (#147): one frame, the server's structured target. */
export function HostGuardCard({
  guard,
  grantId,
  agentId,
  answer,
  reason,
  conversationGrant = false,
  submitting,
  error,
  onApprove,
  onAllowConversation,
  onDecline,
}: {
  guard: HostGuard;
  /** The folder grant the action names, so the desktop can resolve inside/outside (#600). */
  grantId?: string;
  agentId?: string;
  /** Once answered, the card folds into one line. */
  answer?: { label: string; tone: "positive" | "negative" };
  /** The verdict's own sentence; the guard's is the fallback for an older server. */
  reason?: string;
  conversationGrant?: boolean;
  submitting: boolean;
  error: string | null;
  onApprove: () => void;
  onAllowConversation?: () => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  const blocked = guard.blockedBy !== null;
  const outside = useDesktopOutside(guard, grantId);
  return (
    <HostApprovalCard
      action={hostGuardAction(guard, t, outside)}
      agentId={agentId}
      answer={answer}
      blocked={blocked}
      blockedReason={guard.blockedReason ?? guard.reason}
      conversationGrant={conversationGrant}
      error={error}
      onAllowConversation={onAllowConversation}
      onApprove={onApprove}
      onDecline={onDecline}
      reason={reason ?? guard.reason}
      submitting={submitting}
    />
  );
}

/**
 * #600: "outside the folder you granted" has to be true on the person's disk. The server sees a
 * container, where every absolute path is outside; this window asks the desktop, which holds the
 * grant and can follow links and `..`. Until the answer arrives, and in a plain browser, the
 * server's value stands.
 */
function useDesktopOutside(guard: HostGuard, grantId?: string): boolean {
  const shell = desktopShell();
  const [resolved, setResolved] = useState<boolean | null>(null);
  const target = guard.where;
  const absolute =
    target !== undefined &&
    (target.startsWith("/") || /^[A-Za-z]:[\\/]/.test(target));
  useEffect(() => {
    setResolved(null);
    /*
     * #623: a `cd` into the folder by its real path must not read as outside. The server resolves
     * the target through the `cd`; this window checks that resolved path against the real grant,
     * for the file kinds whose target is a path on disk.
     */
    const onDisk =
      guard.kind === "write" ||
      guard.kind === "delete" ||
      guard.kind === "move";
    if (!shell || !grantId || !onDisk || !absolute || !target) return;
    let cancelled = false;
    void shell
      .invoke("host_guard_outside", { grantId, target })
      .then((value) => {
        if (!cancelled && typeof value === "boolean") setResolved(value);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [shell, grantId, guard.kind, absolute, target]);
  return resolved ?? guard.outsideGranted;
}

/**
 * The write or command card for a granted folder: the state the Figma draws as "save a file".
 * It shares the frame, the object block and the answers with the destructive card.
 */
export function HostWriteCard({
  args,
  target,
  agentId,
  answer,
  reason,
  conversationGrant = false,
  submitting,
  error,
  onApprove,
  onAllowConversation,
  onDecline,
}: {
  args: unknown;
  target: unknown;
  agentId?: string;
  answer?: { label: string; tone: "positive" | "negative" };
  reason?: string;
  conversationGrant?: boolean;
  submitting: boolean;
  error: string | null;
  onApprove: () => void;
  onAllowConversation?: () => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  return (
    <HostApprovalCard
      action={hostWriteAction(args, target, t)}
      agentId={agentId}
      answer={answer}
      conversationGrant={conversationGrant}
      error={error}
      onAllowConversation={onAllowConversation}
      onApprove={onApprove}
      onDecline={onDecline}
      reason={reason}
      submitting={submitting}
    />
  );
}

/** Whether an approval is the granted-folder write or command card, not a destructive one. */
export function isHostWriteApproval(toolRef: string): boolean {
  const ref = toolRef.replace(/^mcp\//, "");
  return (
    ref === "host/write_file" ||
    ref === "host-access/write_file" ||
    ref === "host/run_command" ||
    ref === "host-access/run_command"
  );
}

/** The word the collapsed line uses after the answer: "Deleted", "Saved", "Declined". */
export function hostGuardDoneLabel(kind: HostGuard["kind"]): string {
  return {
    delete: "Deleted",
    move: "Moved",
    uninstall: "Uninstalled",
    format: "Formatted",
    prune: "Removed",
    write: "Saved",
    run: "Allowed",
  }[kind];
}

/** The word the collapsed line uses for a write or a command after it is allowed. */
export function hostWriteDoneLabel(toolRef: string): string {
  return toolRef.includes("write_file") ? "Saved" : "Allowed";
}

const GUARD_VERB: Record<HostGuard["kind"], { verb: string; approve: string }> =
  {
    delete: { verb: "delete", approve: "Delete" },
    move: { verb: "move", approve: "Move" },
    uninstall: { verb: "uninstall", approve: "Uninstall" },
    format: { verb: "format", approve: "Format" },
    prune: { verb: "remove", approve: "Remove" },
    write: { verb: "save", approve: "Save" },
    run: { verb: "run", approve: "Allow" },
  };

function guardObjectKind(guard: HostGuard): ObjectKind {
  if (guard.targetKind) return guard.targetKind;
  if (guard.kind === "uninstall") return "app";
  if (guard.kind === "format") return "disk";
  if (guard.kind === "prune") return "volumes";
  if (guard.kind === "write") return "file";
  if (guard.kind === "run") return "terminal";
  return guard.where ? "file" : "folder";
}

function hostGuardAction(
  guard: HostGuard,
  t: TFunction,
  outside: boolean,
): HostApprovalAction {
  const words = GUARD_VERB[guard.kind];
  const objectKind = guardObjectKind(guard);
  const name =
    guard.kind === "run"
      ? guard.command.split("\n")[0]?.trim() || t("a command")
      : (guard.targetName ??
        guard.where?.split(/[\\/]/).filter(Boolean).at(-1) ??
        (guard.kind === "format"
          ? t("the disk")
          : guard.kind === "prune"
            ? t("Docker volumes")
            : guard.kind === "uninstall"
              ? t("an app")
              : t("the items")));
  const count = guard.itemCount;
  const noun =
    guard.kind === "run"
      ? t("a command")
      : guard.kind === "delete" && count != null && count > 1
        ? t("{{count}} files", { count })
        : objectKind === "folder"
          ? t("a folder")
          : objectKind === "file"
            ? t("a file")
            : objectKind === "app"
              ? t("an app")
              : objectKind === "disk"
                ? t("a disk")
                : t("Docker volumes");
  const parent = guard.targetParent ?? guard.where;
  const detail = [
    parent,
    count != null ? t("{{count}} files", { count }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    objectKind,
    objectName: name,
    objectDetail: detail || undefined,
    consequence: guardConsequence(guard, t, outside),
    outside,
    command: guard.command,
    /*
     * A delete the desktop cannot send to the Trash is dangerous even when the classifier called
     * the command ordinary: the red stripe and the filled button say there is no way back.
     */
    danger:
      guard.severity === "danger" ||
      (guard.kind === "delete" && guard.toTrash !== "all"),
    destructive:
      guard.kind === "delete" ||
      guard.kind === "uninstall" ||
      guard.kind === "format" ||
      guard.kind === "prune",
    verb: t(words.verb),
    noun,
    // "Delete" is "Excluir" in the rest of the app; a file is "Apagar" (pt-BR context key).
    approveLabel:
      words.approve === "Delete"
        ? t(words.approve, { context: "host" })
        : t(words.approve),
  };
}

function guardConsequence(
  guard: HostGuard,
  t: TFunction,
  outside: boolean,
): { tone: ConsequenceTone; text: string } {
  if (guard.kind === "run")
    return {
      tone: "info",
      text: t(
        "Runs on your computer. What it changes in the files does not come back on its own.",
      ),
    };
  if (guard.kind === "delete")
    return guard.toTrash === "all"
      ? { tone: "success", text: t("Goes to the Trash. You can get it back.") }
      : {
          tone: "danger",
          text: t("Deletes for good. It can't be undone."),
        };
  if (guard.kind === "move")
    return {
      tone: "info",
      text: t("Moves it to the new place. The original leaves its folder."),
    };
  if (guard.kind === "uninstall")
    return {
      tone: "info",
      text: t("Removes the app from your computer."),
    };
  if (guard.kind === "write")
    return outside
      ? {
          tone: "danger",
          text: t(
            "Writes outside the folder you granted. It can replace a file.",
          ),
        }
      : {
          tone: "info",
          text: t("Saves the file inside the folder you granted."),
        };
  if (guard.kind === "format")
    return {
      tone: "danger",
      text: t("Erases the disk. It can't be undone."),
    };
  return {
    tone: "danger",
    text: t(
      "Removes Docker containers and volumes that are not in use. It can't be undone.",
    ),
  };
}

/** The whole command, always open: "FULL COMMAND · 7 LINES" and Copy above it (#815). */
function FullCommand({ command }: { command: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const lines = command.split("\n").length;
  return (
    <div className="overflow-hidden rounded-lg border border-(--border-default) bg-(--bg-sunken)">
      <div className="flex items-center justify-between gap-2 border-(--border-default) border-b px-3 py-1.5">
        <p className="font-medium text-[11px] text-(--text-muted) uppercase leading-4 tracking-[0.04em]">
          {t("Full command · {{count}} line", {
            count: lines,
            defaultValue:
              lines === 1
                ? "Full command · {{count}} line"
                : "Full command · {{count}} lines",
          })}
        </p>
        <button
          className="rounded-sm font-medium text-xs text-(--text-default) leading-4 outline-none transition-colors hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
          onClick={() => {
            void navigator.clipboard?.writeText(command).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
          type="button"
        >
          {copied ? t("Copied") : t("Copy")}
        </button>
      </div>
      <pre className="m-0 max-h-72 overflow-auto px-3 py-2 font-mono text-xs text-(--text-default) leading-[18px] whitespace-pre-wrap [overflow-wrap:anywhere]">
        {command}
      </pre>
    </div>
  );
}

/** Whether an approval is a command on one of the person's external servers (#815). */
export function isServerSshApproval(toolRef: string): boolean {
  return toolRef.replace(/^mcp\//, "") === "servers/servers_run_ssh";
}

/**
 * The card for `servers_run_ssh` (Figma 510:194666): the server and the Vault key it signs in with,
 * what running as that user means, and the whole command. A host key that changed since the last
 * connection turns the row red and the answer into "Accept the new key and run".
 */
export function serverSshAction(
  args: unknown,
  t: TFunction,
): HostApprovalAction {
  const record =
    args && typeof args === "object" && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {};
  const host = textValue(args, "host") ?? "";
  const user = textValue(args, "user") ?? "root";
  const port =
    typeof record.port === "number" && Number.isFinite(record.port)
      ? record.port
      : 22;
  const secretName = textValue(args, "secretName");
  const command = textValue(args, "command") ?? "";
  const resetHostKey = record.resetHostKey === true;
  return {
    objectKind: "server",
    objectName: `${user}@${host}:${port}`,
    objectDetail: secretName
      ? t(
          "Signs in with the SSH key {{name}} from the Vault. The agent never sees the key.",
          { name: secretName },
        )
      : undefined,
    consequence: resetHostKey
      ? {
          tone: "danger",
          text: t(
            "This server's key changed since the last connection. Only allow it if you reinstalled or replaced the server; otherwise another machine may be posing as it.",
          ),
        }
      : user === "root"
        ? {
            tone: "info",
            text: t(
              "Runs as root. It can install programs and change the server. The whole command is below, nothing is hidden.",
            ),
          }
        : {
            tone: "info",
            text: t(
              "Runs as {{user}}. It can change what this user can reach. The whole command is below, nothing is hidden.",
              { user },
            ),
          },
    command,
    fullCommand: true,
    // A changed host key paints the stripe red, like the Figma state b.
    danger: resetHostKey,
    destructive: false,
    verb: t("run"),
    noun: t("a command on your server"),
    approveLabel: t("Allow"),
    approveOnceLabel: resetHostKey
      ? t("Accept the new key and run")
      : t("Allow"),
  };
}

function textValue(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const found = (value as Record<string, unknown>)[key];
  return typeof found === "string" && found.trim() ? found.trim() : undefined;
}

/** The home folder shortened the way the reference writes it: `/Users/ana/x` → `~/x`. */
function shortPath(path: string): string {
  const home = path.match(/^\/(?:Users|home)\/[^/]+(?=\/|$)/);
  return home ? `~${path.slice(home[0].length)}` : path;
}

function parentPath(path: string): string | undefined {
  const clean = path.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (cut < 0) return undefined;
  return shortPath(clean.slice(0, cut) || "/");
}

/** The granted-folder write or command, with the same frame and words as the destructive card. */
function hostWriteAction(
  args: unknown,
  target: unknown,
  t: TFunction,
): HostApprovalAction {
  const command = textValue(args, "command");
  const path = textValue(args, "path");
  const cwd = textValue(args, "cwd");
  const folder = command
    ? cwd
      ? shortPath(cwd)
      : textValue(target, "displayName")
    : ((path ? parentPath(path) : undefined) ??
      textValue(target, "displayName"));
  if (command) {
    const first = command.split("\n")[0]?.trim() || command;
    /*
     * The agent marks a command that changes the folder or a remote `writable: true`; anything else
     * is a read, and the card says so in the same green as the Figma, instead of warning about
     * changes a `git log` will not make (#625 r2).
     */
    const writable =
      args !== null &&
      typeof args === "object" &&
      !Array.isArray(args) &&
      (args as Record<string, unknown>).writable === true;
    return {
      objectKind: "terminal",
      objectName: first,
      objectDetail: folder,
      consequence: writable
        ? {
            tone: "info",
            text: t(
              "Runs on your computer. What it changes in the files does not come back on its own.",
            ),
          }
        : {
            tone: "read",
            text: t("Only reads. It changes nothing."),
          },
      command,
      danger: false,
      destructive: false,
      verb: t("run"),
      noun: t("a command"),
      approveLabel: t("Allow"),
    };
  }
  const relative = textValue(target, "relativePath") ?? path ?? "";
  const name = relative.split(/[\\/]/).filter(Boolean).at(-1) ?? relative;
  const content = textValue(args, "content");
  return {
    objectKind: "file",
    objectName: name,
    objectDetail: folder,
    consequence: {
      tone: "info",
      text: t(
        "Creates the file. If it already exists, the old content is replaced.",
      ),
    },
    danger: false,
    destructive: false,
    verb: t("save"),
    noun: t("a file"),
    approveLabel: t("Allow"),
    // The old card showed the content; keep it under the exact write request.
    command: `write_file ${shortPath(path ?? relative)}${
      content ? `\n\n${content}` : ""
    }`,
  };
}
