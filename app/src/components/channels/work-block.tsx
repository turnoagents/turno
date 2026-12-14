import {
  IconBulb,
  IconChevronRight,
  IconExternalLink,
  IconFileText,
  IconFolder,
  IconLoader2,
  IconLock,
  IconPencil,
  IconTerminal2,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  memo,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { toast } from "@/components/ui/toast";
import { useNow } from "@/hooks/use-now";
import { secondsBetween } from "@/lib/channels/reasoning-steps";
import type { WorkingStep } from "@/lib/channels/working-step";
import { readOutcome } from "@/lib/computers/activity";
import {
  type HostFolderGrant,
  hostAccessQueryOptions,
} from "@/lib/computers/host-access";
import { invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { hostDiff } from "@/lib/files/host-diff";
import type { HostFileTarget } from "@/lib/files/host-file";
import {
  asText,
  forDisplay,
  refusalOf,
  toolResultFailed,
} from "@/lib/plugins/tool-result";
import { cn } from "@/lib/utils";
import { codingOutcome } from "./coding-tool-cards";
import { LiveLabel } from "./live-label";
import { ReasoningBody } from "./reasoning-row";
import {
  type StepDetails,
  StepRow,
  stepDetails,
  ToolUndoLine,
  type WorkEntry,
  type WorkGroup,
} from "./tool-activity";
import { DrawnWhenOpened, useDrawnOnceOpened } from "./tool-line";

/**
 * The block of work a turn did (#649): the thoughts, the short phrases the Bot wrote between them,
 * and the tools it ran, in one row between the person's message and the answer.
 *
 * CLOSED BY DEFAULT, IN EVERY STATE. The live header names what is happening; the person opens it to
 * see the timeline, and a block they opened stays open when the turn ends. The final answer is not
 * here: the transcript draws it as ordinary prose under the block. Neither is an approval card, a
 * question, a request for help or a failed step: the grouping closes the block before them.
 *
 * THE HEIGHT ANIMATES WITHOUT MEASURING ANYTHING (#649). The body is a grid whose
 * `grid-template-rows` goes from `0fr` to `1fr` in 220 ms on the way open and 180 ms on the way
 * closed; the content fades in 40 ms later. `prefers-reduced-motion` drops both and keeps the
 * instant switch. A new step fades up 4 px on its own, once, because its element is new.
 */
export type WorkBlockProps = {
  group: WorkGroup;
  /** The turn is in flight and this is its newest row: the header says what is happening. */
  active: boolean;
  /** The conversation's one agent, whose face the header draws. */
  agentId?: string;
  /** When the server saw the answer, so a finished block's duration includes it. */
  endedAt?: string;
  /** When this browser saw the turn start; the live clock counts from here (#454). */
  liveStartedAt?: number | null;
  /** The step the working band found, in the words the tool lines use (#454). */
  liveStep?: WorkingStep | null;
  threadId?: string;
  /** Opens the person's preview of a file a host tool read, changed or created (#664). */
  onOpenHostFile?: (file: HostFileTarget) => void;
  /** Optional lifted expansion state so user choice survives live transitions (#839). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/** Maximum number of work entries rendered at once inside an opened WorkBlock. */
const WORK_BLOCK_STEP_WINDOW = 25;

function WorkBlockBody({
  group,
  active,
  agentId,
  endedAt,
  liveStartedAt = null,
  liveStep = null,
  threadId,
  onOpenHostFile,
  open: openProp,
  onOpenChange,
}: WorkBlockProps) {
  const { t } = useTranslation();
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : internalOpen;
  const [everOpened, setEverOpened] = useState(open);
  useEffect(() => {
    if (open) setEverOpened(true);
  }, [open]);
  const [visibleEntries, setVisibleEntries] = useState(WORK_BLOCK_STEP_WINDOW);
  const bodyId = useId();
  const hasHostFile = useMemo(
    () =>
      group.entries.some(
        (entry) =>
          entry.kind === "tool" &&
          HOST_FILE_TOOLS.has(entry.toolCall.function.name),
      ),
    [group.entries],
  );
  const hostAccess = useQuery({
    ...hostAccessQueryOptions(),
    enabled: onOpenHostFile !== undefined && Boolean(agentId) && hasHostFile,
  });
  const hostGrants = hostAccess.data?.grants;
  const tools = useMemo(
    () => group.entries.filter((entry) => entry.kind === "tool"),
    [group.entries],
  );
  const lastCommandId = useMemo(() => {
    if (!everOpened) return undefined;
    for (let index = group.entries.length - 1; index >= 0; index -= 1) {
      const entry = group.entries[index];
      if (entry?.kind === "tool" && commandOf(entry) !== undefined)
        return entry.id;
    }
    return undefined;
  }, [everOpened, group.entries]);
  const nextTimes = useMemo(
    () => (everOpened ? nextTimeOf(group.entries, endedAt) : undefined),
    [everOpened, group.entries, endedAt],
  );
  const hiddenCount = Math.max(0, group.entries.length - visibleEntries);
  const steps = useMemo(
    () =>
      everOpened
        ? stepsOf(
            hiddenCount > 0 ? group.entries.slice(hiddenCount) : group.entries,
          )
        : [],
    [everOpened, group.entries, hiddenCount],
  );
  const seconds = secondsBetween(
    group.startedAt,
    endedAt ?? lastTimeOf(group.entries),
  );
  const duration = seconds === undefined ? undefined : formatDuration(seconds);
  const count = group.entries.filter((entry) => entry.kind !== "text").length;
  const finishedLabel =
    duration !== undefined
      ? count === 0
        ? t("Worked for {{duration}}", { duration })
        : count === 1
          ? t("Worked for {{duration}} · 1 work step", {
              duration,
              defaultValue: `Worked for ${duration} · 1 step`,
            })
          : t("Worked for {{duration}} · {{count}} work steps", {
              count,
              duration,
              defaultValue: `Worked for ${duration} · ${count} steps`,
            })
      : count === 0
        ? t("Worked")
        : count === 1
          ? t("1 work step", { defaultValue: "1 step" })
          : t("{{count}} work steps", {
              count,
              defaultValue: `${count} steps`,
            });
  const liveLabel = liveStep
    ? liveStep.labelIsKey
      ? t(liveStep.label)
      : liveStep.label
    : t("Working…");
  const parsedGroupStartedAt = group.startedAt
    ? Date.parse(group.startedAt)
    : Number.NaN;
  const elapsedAnchor =
    liveStartedAt ??
    (Number.isFinite(parsedGroupStartedAt) ? parsedGroupStartedAt : null);
  const stepCount = liveStep?.actions ?? 0;

  return (
    <section className="min-w-0" data-slot="work-block">
      <button
        aria-controls={bodyId}
        aria-expanded={open}
        className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          setEverOpened(true);
          const next = !open;
          if (isControlled) onOpenChange?.(next);
          else {
            setInternalOpen(next);
            onOpenChange?.(next);
          }
        }}
        type="button"
      >
        {agentId ? (
          <ChannelAvatar
            participantIds={[agentId]}
            size={24}
            state={active ? "working" : "idle"}
          />
        ) : (
          <span aria-hidden className="size-6 shrink-0" />
        )}
        <span
          className={cn(
            "min-w-0 truncate text-sm",
            active
              ? "text-(--text-strong) tool-line-running"
              : "text-(--text-muted)",
          )}
        >
          {active ? <LiveLabel text={liveLabel} /> : finishedLabel}
        </span>
        {active && (stepCount > 0 || elapsedAnchor !== null) ? (
          <span
            aria-hidden
            className="flex shrink-0 items-center gap-1 text-(--text-muted) text-xs tabular-nums"
          >
            {stepCount > 0 ? (
              <span>{t("step {{number}}", { number: stepCount })}</span>
            ) : null}
            {stepCount > 0 && elapsedAnchor !== null ? <span>·</span> : null}
            {elapsedAnchor !== null ? (
              <Elapsed startedAt={elapsedAnchor} />
            ) : null}
          </span>
        ) : null}
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-(--text-muted) transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
          stroke={2}
        />
      </button>
      <div
        className={cn(
          "grid transition-[grid-template-rows] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
          open ? "duration-[220ms]" : "duration-[180ms]",
        )}
        id={bodyId}
        inert={!open}
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <DrawnWhenOpened.Provider value={!active}>
          <div className="relative overflow-hidden">
            {everOpened ? (
              <div
                className={cn(
                  "pt-1 transition-opacity duration-[160ms] motion-reduce:transition-none",
                  open ? "opacity-100 delay-[40ms]" : "opacity-0 delay-0",
                )}
              >
                {active ? null : <CountsLine entries={group.entries} />}
                {hiddenCount > 0 ? (
                  <button
                    className="mb-2 ml-[27px] rounded-md px-1.5 py-0.5 text-left text-(--text-muted) text-xs outline-none transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    data-slot="work-block-show-earlier"
                    onClick={() =>
                      setVisibleEntries(
                        (current) => current + WORK_BLOCK_STEP_WINDOW,
                      )
                    }
                    type="button"
                  >
                    {t("Show earlier ({{count}})", { count: hiddenCount })}
                  </button>
                ) : null}
                <div className="flex flex-col pl-[5px]">
                  {steps.map((step, index) => {
                    const last = index === steps.length - 1;
                    const current = active && last;
                    return (
                      <div className="work-step-in flex gap-2.5" key={step.key}>
                        <div className="flex w-3.5 shrink-0 flex-col items-center gap-1 self-stretch">
                          <span
                            aria-hidden
                            className={cn(
                              "mt-[7px] size-[7px] shrink-0 rounded-full",
                              current
                                ? "bg-(--text-strong)"
                                : "bg-(--text-faint)",
                            )}
                          />
                          {last ? null : (
                            <span
                              aria-hidden
                              className="w-px flex-1 bg-border"
                            />
                          )}
                        </div>
                        <div
                          className={cn("min-w-0 flex-1", last ? "" : "pb-3")}
                          data-work-step
                        >
                          {step.title ? (
                            <p
                              className={cn(
                                "text-sm font-medium leading-[22px]",
                                current
                                  ? "text-(--text-strong)"
                                  : "text-foreground",
                              )}
                            >
                              {step.title.text}
                            </p>
                          ) : null}
                          <ul className="flex flex-col gap-1">
                            {step.entries.map((entry) => (
                              <EntryRow
                                active={active}
                                agentId={agentId}
                                current={current}
                                defaultOpen={
                                  entry.id === lastCommandId && !active
                                }
                                entry={entry}
                                hostGrants={hostGrants}
                                key={entry.id}
                                nextAt={nextTimes?.get(entry.id)}
                                onOpenHostFile={onOpenHostFile}
                              />
                            ))}
                          </ul>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </DrawnWhenOpened.Provider>
      </div>
      <ToolUndoLine
        steps={tools.map(
          (entry) => entry as Extract<WorkEntry, { kind: "tool" }>,
        )}
        threadId={threadId}
      />
      <PendingApprovals
        toolCallIds={tools.map(
          (entry) =>
            (entry as Extract<WorkEntry, { kind: "tool" }>).toolCall.id,
        )}
      />
    </section>
  );
}

/**
 * WHETHER THIS BLOCK WOULD DRAW THE SAME THING (#671).
 *
 * Every chunk of a reply rebuilds the transcript's items, and each entry in a block is a new object
 * each time, so `memo`'s own comparison never holds and every block in the conversation redrew on
 * every chunk. What a step draws is compared instead — its id, its words, the call it made, the
 * answer it got — so a block nobody touched costs one walk over its entries per chunk rather than a
 * fresh timeline of steps, rows and icons behind a disclosure that is closed.
 */
function sameEntry(left: WorkEntry, right: WorkEntry): boolean {
  if (left === right) return true;
  if (left.id !== right.id || left.kind !== right.kind) return false;
  // The step timeline times every entry by `at`, so a thought or title whose clock arrives later
  // must redraw even when its words did not change.
  if (left.kind === "text" && right.kind === "text")
    return left.text === right.text && left.at === right.at;
  if (left.kind === "reasoning" && right.kind === "reasoning")
    return left.text === right.text && left.at === right.at;
  if (left.kind !== "tool" || right.kind !== "tool") return false;
  return (
    left.result === right.result &&
    left.messageId === right.messageId &&
    left.at === right.at &&
    left.resultAt === right.resultAt &&
    left.toolCall.function.name === right.toolCall.function.name &&
    left.toolCall.function.arguments === right.toolCall.function.arguments
  );
}

function sameWorkBlock(
  previous: WorkBlockProps,
  next: WorkBlockProps,
): boolean {
  if (
    previous.active !== next.active ||
    previous.agentId !== next.agentId ||
    previous.endedAt !== next.endedAt ||
    previous.liveStartedAt !== next.liveStartedAt ||
    previous.threadId !== next.threadId ||
    previous.onOpenHostFile !== next.onOpenHostFile ||
    previous.open !== next.open ||
    Boolean(previous.onOpenChange) !== Boolean(next.onOpenChange)
  )
    return false;
  const before = previous.liveStep;
  const after = next.liveStep;
  if (before !== after) {
    if (!before || !after) return false;
    if (
      before.label !== after.label ||
      before.labelIsKey !== after.labelIsKey ||
      before.actions !== after.actions ||
      before.kind !== after.kind
    )
      return false;
  }
  if (previous.group.id !== next.group.id) return false;
  if (previous.group.startedAt !== next.group.startedAt) return false;
  const left = previous.group.entries;
  const right = next.group.entries;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const entry = left[index];
    const other = right[index];
    if (!entry || !other || !sameEntry(entry, other)) return false;
  }
  return true;
}

export const WorkBlock = memo(WorkBlockBody, sameWorkBlock);

/** One step of the timeline: the Bot's phrase, and the thought and calls under it. */
type BlockStep = {
  key: string;
  title?: Extract<WorkEntry, { kind: "text" }>;
  entries: WorkEntry[];
};

function stepsOf(entries: readonly WorkEntry[]): BlockStep[] {
  const steps: BlockStep[] = [];
  for (const entry of entries) {
    if (entry.kind === "text") {
      steps.push({ key: entry.id, title: entry, entries: [] });
      continue;
    }
    const current = steps.at(-1);
    if (current) current.entries.push(entry);
    else steps.push({ key: entry.id, entries: [entry] });
  }
  return steps;
}

function EntryRow({
  entry,
  active,
  current,
  nextAt,
  defaultOpen,
  agentId,
  hostGrants,
  onOpenHostFile,
}: {
  entry: WorkEntry;
  active: boolean;
  current: boolean;
  nextAt?: string;
  defaultOpen: boolean;
  agentId?: string;
  hostGrants?: readonly HostFolderGrant[];
  onOpenHostFile?: (file: HostFileTarget) => void;
}) {
  if (entry.kind === "reasoning")
    return (
      <ReasoningLine
        active={active}
        current={current}
        entry={entry}
        nextAt={nextAt}
      />
    );
  if (entry.kind !== "tool") return null;
  const command = commandOf(entry);
  if (command !== undefined)
    return (
      <CommandLine
        active={active}
        command={command}
        defaultOpen={defaultOpen}
        entry={entry}
      />
    );
  const read = readOf(entry);
  if (read !== undefined)
    return (
      <ReadLine
        active={active}
        agentId={agentId}
        entry={entry}
        hostGrants={hostGrants}
        onOpenHostFile={onOpenHostFile}
        read={read}
      />
    );
  const edit = editOf(entry);
  if (edit !== undefined)
    return (
      <EditLine
        active={active}
        agentId={agentId}
        edit={edit}
        entry={entry}
        hostGrants={hostGrants}
        onOpenHostFile={onOpenHostFile}
      />
    );
  return <GenericLine active={active} entry={entry} />;
}

type Read = {
  path: string;
  start?: number;
  count?: number;
  grantId?: string;
};
type Edit = {
  path: string;
  write: boolean;
  added: number;
  removed: number;
  grantId?: string;
  oldText?: string;
  newText?: string;
  content?: string;
};

const HOST_FILE_TOOLS = new Set([
  "host_read_file",
  "host_edit_file",
  "host_write_file",
]);

const COMMAND_TOOLS = new Set([
  "host_run_command",
  "run_command",
  "computer_run_command",
  "Bash",
]);
const READ_TOOLS = new Set([
  "host_read_file",
  "read_file",
  "computer_read_file",
  "Read",
]);
const EDIT_TOOLS = new Set([
  "host_edit_file",
  "host_write_file",
  "computer_edit_file",
  "computer_write_file",
  "Edit",
  "Write",
  "MultiEdit",
]);

function argsOf(text: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function commandOf(
  entry: Extract<WorkEntry, { kind: "tool" }>,
): string | undefined {
  if (!COMMAND_TOOLS.has(entry.toolCall.function.name)) return undefined;
  return textOf(argsOf(entry.toolCall.function.arguments).command);
}

function readOf(entry: Extract<WorkEntry, { kind: "tool" }>): Read | undefined {
  if (!READ_TOOLS.has(entry.toolCall.function.name)) return undefined;
  const args = argsOf(entry.toolCall.function.arguments);
  const path =
    textOf(args.relativePath) ?? textOf(args.file_path) ?? textOf(args.path);
  if (path === undefined) return undefined;
  const start = numberValue(args.startLine);
  const count = numberValue(args.lineCount);
  const grantId = textOf(args.grantId);
  return {
    path,
    ...(start === undefined ? {} : { start }),
    ...(count === undefined ? {} : { count }),
    ...(grantId === undefined ? {} : { grantId }),
  };
}

function editOf(entry: Extract<WorkEntry, { kind: "tool" }>): Edit | undefined {
  const name = entry.toolCall.function.name;
  if (!EDIT_TOOLS.has(name)) return undefined;
  const args = argsOf(entry.toolCall.function.arguments);
  const path =
    textOf(args.relativePath) ?? textOf(args.file_path) ?? textOf(args.path);
  if (path === undefined) return undefined;
  const grantId = textOf(args.grantId);
  const base = {
    path,
    ...(grantId === undefined ? {} : { grantId }),
  };
  if (name === "MultiEdit" && Array.isArray(args.edits)) {
    let added = 0;
    let removed = 0;
    for (const edit of args.edits) {
      if (!edit || typeof edit !== "object") continue;
      const pair = edit as Record<string, unknown>;
      const diff = hostDiff(
        textOf(pair.old_string ?? pair.oldText) ?? "",
        textOf(pair.new_string ?? pair.newText) ?? "",
      );
      added += diff.added;
      removed += diff.removed;
    }
    return { ...base, write: false, added, removed };
  }
  const write =
    name === "host_write_file" ||
    name === "computer_write_file" ||
    name === "Write";
  if (write) {
    const content = textOf(args.content);
    return {
      ...base,
      write: true,
      added: hostDiff("", content ?? "").added,
      removed: 0,
      ...(content === undefined ? {} : { content }),
    };
  }
  const oldText = textOf(args.oldText) ?? textOf(args.old_string);
  const newText = textOf(args.newText) ?? textOf(args.new_string);
  const diff = hostDiff(oldText ?? "", newText ?? "");
  return {
    ...base,
    write: false,
    added: diff.added,
    removed: diff.removed,
    ...(oldText === undefined ? {} : { oldText }),
    ...(newText === undefined ? {} : { newText }),
  };
}

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/**
 * A path with `.` and `..` resolved, or undefined when a `..` would climb above where it started.
 * The browser has no `node:path`, and the link must not be offered for `src/../../etc/passwd` just
 * because the string starts with something the grant holds; the server refuses it either way, but the
 * block should not promise an action it knows is outside.
 */
function normalizedPath(path: string): string | undefined {
  const slashed = path.replace(/\\/g, "/");
  const drive = /^[A-Za-z]:/.exec(slashed)?.[0] ?? "";
  const rest = drive ? slashed.slice(drive.length) : slashed;
  const parts: string[] = [];
  for (const segment of rest.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  const prefix = drive ? `${drive}/` : rest.startsWith("/") ? "/" : "";
  return `${prefix}${parts.join("/")}`;
}

/** Whether the grant's root holds an already normalized path. */
function grantHolds(grant: HostFolderGrant, normalized: string): boolean {
  const root = normalizedPath(grant.root ?? "");
  if (root === undefined) return false;
  return (
    normalized === root ||
    (root.endsWith("/")
      ? normalized.startsWith(root)
      : normalized.startsWith(`${root}/`))
  );
}

/** The live grant of this Bot that holds `path`, or undefined when the app cannot say it does. */
function hostGrantFor(
  grants: readonly HostFolderGrant[],
  botId: string | undefined,
  path: string,
  grantId: string | undefined,
): HostFolderGrant | undefined {
  if (!botId) return undefined;
  const live = grants.filter(
    (grant) =>
      grant.botId === botId && !grant.revoked && typeof grant.root === "string",
  );
  const normalized = normalizedPath(path);
  if (normalized === undefined) return undefined;
  const absolute =
    normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized);
  if (grantId) {
    const named = live.find((grant) => grant.id === grantId);
    // The tool named a grant; an absolute path outside it is not that grant's file.
    return named && (!absolute || grantHolds(named, normalized))
      ? named
      : undefined;
  }
  if (absolute) {
    return live
      .filter((grant) => grantHolds(grant, normalized))
      .sort(
        (left, right) => (right.root?.length ?? 0) - (left.root?.length ?? 0),
      )[0];
  }
  return live.length === 1 ? live[0] : undefined;
}

/** The target the preview and the Mac menu need, with the path relative to the grant. */
function hostTargetFor(
  grants: readonly HostFolderGrant[],
  botId: string | undefined,
  mode: HostFileTarget["mode"],
  path: string,
  grantId: string | undefined,
  details: {
    startLine?: number;
    lineCount?: number;
    oldText?: string;
    newText?: string;
    content?: string;
  },
): HostFileTarget | undefined {
  const grant = hostGrantFor(grants, botId, path, grantId);
  if (!grant || !botId) return undefined;
  const root = normalizedPath(grant.root ?? "");
  const normalized = normalizedPath(path) ?? path.replace(/\\/g, "/");
  const relativePath =
    root !== undefined &&
    normalized !== root &&
    (root.endsWith("/")
      ? normalized.startsWith(root)
      : normalized.startsWith(`${root}/`))
      ? normalized.slice(
          root === "/" || root.endsWith("/") ? root.length : root.length + 1,
        )
      : normalized;
  return {
    botId,
    grantId: grant.id,
    path,
    relativePath,
    mode,
    ...(details.startLine === undefined
      ? {}
      : { startLine: details.startLine }),
    ...(details.lineCount === undefined
      ? {}
      : { lineCount: details.lineCount }),
    ...(details.oldText === undefined ? {} : { oldText: details.oldText }),
    ...(details.newText === undefined ? {} : { newText: details.newText }),
    ...(details.content === undefined ? {} : { content: details.content }),
  };
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** When a step ended, as the server timed it: a tool's answer, or a message's own clock. */
function entryTime(entry: WorkEntry): string | undefined {
  return entry.kind === "tool" ? (entry.resultAt ?? entry.at) : entry.at;
}

/** The first clock after each entry: the next message's start, or the answer, for a thought's duration. */
function nextTimeOf(
  entries: readonly WorkEntry[],
  endedAt?: string,
): Map<string, string | undefined> {
  const next = new Map<string, string | undefined>();
  let following = endedAt;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry) continue;
    next.set(entry.id, following);
    // A thought ends when the next thing starts, not when a tool's answer comes back.
    const start =
      entry.at ?? (entry.kind === "tool" ? entry.resultAt : undefined);
    if (start !== undefined) following = start;
  }
  return next;
}

function lastTimeOf(entries: readonly WorkEntry[]): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const time = entries[index] ? entryTime(entries[index]) : undefined;
    if (time !== undefined) return time;
  }
  return undefined;
}

function Elapsed({ startedAt }: { startedAt: number }) {
  const now = useNow(true, 1000);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </>
  );
}

function RunningClock({ since }: { since: number }) {
  const { t } = useTranslation();
  const now = useNow(true, 1000);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return <>{t("running · {{time}}", { time })}</>;
}

function Status({
  active,
  failed,
  refused,
  pending,
}: {
  active: boolean;
  failed: boolean;
  refused: boolean;
  pending: boolean;
}) {
  const { t } = useTranslation();
  if (pending)
    return (
      <span className="shrink-0">
        {active ? t("In progress") : t("Not completed")}
      </span>
    );
  if (refused)
    return <span className="shrink-0 text-destructive">{t("Blocked")}</span>;
  if (failed)
    return (
      <span className="shrink-0 text-amber-600 dark:text-amber-500">
        {t("Didn't work")}
      </span>
    );
  return null;
}

function CommandLine({
  entry,
  command,
  active,
  defaultOpen,
}: {
  entry: Extract<WorkEntry, { kind: "tool" }>;
  command: string;
  active: boolean;
  defaultOpen: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const pending = entry.result === undefined;
  const computerOutcome = readOutcome(entry.result);
  const runStopped =
    computerOutcome !== null &&
    computerOutcome.ok === false &&
    (computerOutcome.stopped === true || computerOutcome.runStopped === true);
  const running = pending && active;
  const stopped = (pending && !active) || runStopped;
  const coding =
    entry.toolCall.function.name === "Bash"
      ? codingOutcome(entry.result, active)
      : null;
  const output = stopped
    ? undefined
    : coding
      ? coding.text.trim() || undefined
      : entry.result === undefined
        ? undefined
        : forDisplay(asText(entry.result)).trim() || undefined;
  const failed = stopped
    ? false
    : coding
      ? coding.state === "failed"
      : entry.result !== undefined && toolResultFailed(entry.result);
  const exitCode = coding?.state === "failed" ? coding.exitCode : undefined;
  const refused =
    entry.result !== undefined && refusalOf(asText(entry.result)) !== undefined;
  const since = entry.at === undefined ? undefined : Date.parse(entry.at);

  const contents = useDrawnOnceOpened(
    defaultOpen && output !== undefined && !touched.current,
  );
  useEffect(() => {
    if (defaultOpen && output !== undefined && !touched.current) setOpen(true);
  }, [defaultOpen, output]);

  const content = (
    <>
      <IconTerminal2
        aria-hidden
        className="size-3.5 shrink-0 text-(--text-muted)"
        stroke={2}
      />
      <span className="shrink-0">{t("Ran", { context: "work" })}</span>
      <code
        className="min-w-0 truncate rounded bg-muted/60 px-1.5 py-px font-mono text-foreground text-xs"
        title={command}
      >
        {command}
      </code>
      {running ? (
        <IconLoader2
          aria-hidden
          className="size-3 shrink-0 animate-spin text-(--text-muted)"
          stroke={2}
        />
      ) : null}
      {running && since !== undefined && Number.isFinite(since) ? (
        <RunningClock since={since} />
      ) : null}
      {!running ? (
        exitCode !== undefined ? (
          <span className="shrink-0 text-amber-600 dark:text-amber-500">
            {t("Exit code {{code}}", { code: exitCode })}
          </span>
        ) : (
          <Status
            active={active}
            failed={failed}
            pending={stopped}
            refused={refused}
          />
        )
      ) : null}
      {!running && output !== undefined ? (
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-(--text-muted) transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
          stroke={2}
        />
      ) : null}
    </>
  );

  return (
    <li className="min-w-0">
      {output === undefined ? (
        <div className="flex min-w-0 items-center gap-2 text-(--text-muted) text-[13px] leading-5">
          {content}
        </div>
      ) : (
        <button
          aria-expanded={open}
          className="flex w-full min-w-0 items-center gap-2 rounded text-left text-(--text-muted) text-[13px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            touched.current = true;
            contents.onSummaryClick();
            setOpen((current) => !current);
          }}
          type="button"
        >
          {content}
        </button>
      )}
      {output !== undefined && contents.drawn ? (
        <div
          className={cn(
            "grid transition-[grid-template-rows] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
            open ? "duration-[180ms]" : "duration-[180ms]",
          )}
          style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        >
          <div className="relative overflow-hidden">
            <pre className="mt-1 mb-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 px-3 py-2 font-mono text-(--text-muted) text-xs leading-[18px]">
              {output}
            </pre>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The filename in "Read", "Edited" and "Created" (#664): a native button that opens the person's
 * preview, and, in the Mac app, a right-click menu with the two desktop actions. A browser keeps
 * only the preview because neither command exists there.
 */
function HostFileLink({
  target,
  path,
  onOpen,
  children,
}: {
  target: HostFileTarget;
  path: string;
  onOpen: (file: HostFileTarget) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const button = (
    // biome-ignore lint/a11y/useSemanticElements: It opens the panel, not a URL; the native button keeps Enter/Space and the tab order, and role=link is what the row is.
    <button
      aria-label={`${t("Open file")}: ${path}`}
      className="min-w-0 truncate rounded-sm text-left underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => onOpen(target)}
      role="link"
      title={path}
      type="button"
    >
      {children}
    </button>
  );
  if (desktopShell() === null) return button;
  const run = async (command: "open_host_file" | "reveal_host_file") => {
    try {
      await invokeDesktop(command, {
        botId: target.botId,
        grantId: target.grantId,
        relativePath: target.relativePath ?? target.path,
      });
    } catch {
      toast.add({
        title: t("Couldn't open this file. Try again."),
        type: "error",
      });
    }
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger className="flex min-w-0">{button}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onClick={() => void run("open_host_file")}>
          <IconExternalLink aria-hidden className="size-4" />
          {t("Open in default app")}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void run("reveal_host_file")}>
          <IconFolder aria-hidden className="size-4" />
          {t("Show in Finder")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ReadLine({
  entry,
  read,
  active,
  agentId,
  hostGrants,
  onOpenHostFile,
}: {
  entry: Extract<WorkEntry, { kind: "tool" }>;
  read: Read;
  active: boolean;
  agentId?: string;
  hostGrants?: readonly HostFolderGrant[];
  onOpenHostFile?: (file: HostFileTarget) => void;
}) {
  const { t } = useTranslation();
  const pending = entry.result === undefined;
  const coding = codingOutcome(entry.result, active);
  const failed =
    coding.state === "failed" ||
    (entry.result !== undefined && failedResult(entry.result));
  const refused =
    entry.result !== undefined && refusalOf(asText(entry.result)) !== undefined;
  const range =
    read.start !== undefined
      ? read.count !== undefined
        ? `${read.start}–${read.start + read.count - 1}`
        : `${read.start}–`
      : read.count !== undefined
        ? `${read.count} lines`
        : undefined;
  const target =
    onOpenHostFile === undefined ||
    !HOST_FILE_TOOLS.has(entry.toolCall.function.name)
      ? undefined
      : hostTargetFor(
          hostGrants ?? [],
          agentId,
          "read",
          read.path,
          read.grantId,
          {
            ...(read.start === undefined ? {} : { startLine: read.start }),
            ...(read.count === undefined ? {} : { lineCount: read.count }),
          },
        );
  const hostFile = HOST_FILE_TOOLS.has(entry.toolCall.function.name);
  const outside =
    hostFile && agentId !== undefined && hostGrants !== undefined && !target;
  const name = (
    <>
      {fileName(read.path)}
      {range === undefined ? null : ` · ${range}`}
    </>
  );
  return (
    <li className="flex min-w-0 items-center gap-2 text-(--text-muted) text-[13px] leading-5">
      <IconFileText
        aria-hidden
        className="size-3.5 shrink-0 text-(--text-muted)"
        stroke={2}
      />
      <span className="shrink-0">{t("Read")}</span>
      {target && onOpenHostFile ? (
        <HostFileLink onOpen={onOpenHostFile} path={read.path} target={target}>
          {name}
        </HostFileLink>
      ) : (
        <span
          className="min-w-0 truncate"
          title={
            outside ? t("Outside the folder this agent can use") : read.path
          }
        >
          {name}
          {outside ? (
            <span className="sr-only">
              {t("Outside the folder this agent can use")}
            </span>
          ) : null}
        </span>
      )}
      {outside ? (
        <IconLock aria-hidden className="size-3 shrink-0 text-(--text-muted)" />
      ) : null}
      <Status
        active={active}
        failed={failed}
        pending={pending}
        refused={refused}
      />
    </li>
  );
}

function EditLine({
  entry,
  edit,
  active,
  agentId,
  hostGrants,
  onOpenHostFile,
}: {
  entry: Extract<WorkEntry, { kind: "tool" }>;
  edit: Edit;
  active: boolean;
  agentId?: string;
  hostGrants?: readonly HostFolderGrant[];
  onOpenHostFile?: (file: HostFileTarget) => void;
}) {
  const { t } = useTranslation();
  const pending = entry.result === undefined;
  const coding = codingOutcome(entry.result, active);
  const failed =
    coding.state === "failed" ||
    (entry.result !== undefined && failedResult(entry.result));
  const refused =
    entry.result !== undefined && refusalOf(asText(entry.result)) !== undefined;
  const target =
    onOpenHostFile === undefined ||
    !HOST_FILE_TOOLS.has(entry.toolCall.function.name)
      ? undefined
      : hostTargetFor(
          hostGrants ?? [],
          agentId,
          edit.write ? "write" : "edit",
          edit.path,
          edit.grantId,
          {
            ...(edit.oldText === undefined ? {} : { oldText: edit.oldText }),
            ...(edit.newText === undefined ? {} : { newText: edit.newText }),
            ...(edit.content === undefined ? {} : { content: edit.content }),
          },
        );
  const hostFile = HOST_FILE_TOOLS.has(entry.toolCall.function.name);
  const outside =
    hostFile && agentId !== undefined && hostGrants !== undefined && !target;
  return (
    <li className="flex min-w-0 items-center gap-2 text-(--text-muted) text-[13px] leading-5">
      <IconPencil
        aria-hidden
        className="size-3.5 shrink-0 text-(--text-muted)"
        stroke={2}
      />
      <span className="shrink-0">
        {t(edit.write ? "Created" : "Edited", { context: "work" })}
      </span>
      {target && onOpenHostFile ? (
        <HostFileLink onOpen={onOpenHostFile} path={edit.path} target={target}>
          {fileName(edit.path)}
        </HostFileLink>
      ) : (
        <span
          className="min-w-0 truncate"
          title={
            outside ? t("Outside the folder this agent can use") : edit.path
          }
        >
          {fileName(edit.path)}
          {outside ? (
            <span className="sr-only">
              {t("Outside the folder this agent can use")}
            </span>
          ) : null}
        </span>
      )}
      {outside ? (
        <IconLock aria-hidden className="size-3 shrink-0 text-(--text-muted)" />
      ) : null}
      {edit.added > 0 || edit.removed > 0 ? (
        <span className="flex shrink-0 items-center gap-1 font-mono text-xs">
          {edit.added > 0 ? (
            <span className="text-success">+{edit.added}</span>
          ) : null}
          {edit.removed > 0 ? (
            <span className="text-destructive">−{edit.removed}</span>
          ) : null}
        </span>
      ) : null}
      <Status
        active={active}
        failed={failed}
        pending={pending}
        refused={refused}
      />
    </li>
  );
}

function GenericLine({
  entry,
  active,
}: {
  entry: Extract<WorkEntry, { kind: "tool" }>;
  active: boolean;
}) {
  const step: StepDetails = stepDetails(entry);
  return <StepRow active={active} step={step} />;
}

function failedResult(result: string): boolean {
  return toolResultFailed(result);
}

function ReasoningLine({
  entry,
  active,
  current,
  nextAt,
}: {
  entry: Extract<WorkEntry, { kind: "reasoning" }>;
  active: boolean;
  current: boolean;
  nextAt?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  const live = active && current;
  const seconds = secondsBetween(entry.at, nextAt);
  const label = live
    ? t("Thinking…")
    : seconds === undefined
      ? t("Reasoning")
      : t("Thought for {{duration}}", {
          duration: formatDuration(seconds),
        });
  return (
    <li className="min-w-0">
      <button
        aria-controls={bodyId}
        aria-expanded={open}
        className="flex min-w-0 items-center gap-2 rounded text-left text-(--text-muted) text-[13px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <IconBulb
          aria-hidden
          className="size-3.5 shrink-0 text-(--text-muted)"
          stroke={2}
        />
        <span className={cn("min-w-0 truncate", live && "tool-line-running")}>
          {label}
        </span>
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-(--text-muted) transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
          stroke={2}
        />
      </button>
      <div
        className="grid transition-[grid-template-rows] duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
        id={bodyId}
        inert={!open}
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="relative overflow-hidden">
          <ReasoningBody live={live} text={entry.text} />
        </div>
      </div>
    </li>
  );
}

function CountsLine({ entries }: { entries: readonly WorkEntry[] }) {
  const { t } = useTranslation();
  const files = entries.filter(
    (entry) =>
      entry.kind === "tool" && READ_TOOLS.has(entry.toolCall.function.name),
  ).length;
  const commands = entries.filter(
    (entry) =>
      entry.kind === "tool" && COMMAND_TOOLS.has(entry.toolCall.function.name),
  ).length;
  const edits = entries.filter(
    (entry) =>
      entry.kind === "tool" && EDIT_TOOLS.has(entry.toolCall.function.name),
  ).length;
  const parts: string[] = [];
  if (files > 0)
    parts.push(
      files === 1
        ? t("1 file read")
        : t("{{count}} files read", { count: files }),
    );
  if (commands > 0)
    parts.push(
      commands === 1
        ? t("1 command")
        : t("{{count}} commands", { count: commands }),
    );
  if (edits > 0)
    parts.push(
      edits === 1 ? t("1 edit") : t("{{count}} edits", { count: edits }),
    );
  if (parts.length === 0) return null;
  return (
    <p className="pb-2.5 pl-[27px] text-(--text-muted) text-[13px] leading-5">
      {parts.join(" · ")}
    </p>
  );
}
