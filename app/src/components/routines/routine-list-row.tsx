import {
  IconAlertTriangle,
  IconChevronRight,
  IconCircleCheck,
  IconClock,
  IconLoader2,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerSkipForward,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { Switch } from "@/components/ui/switch";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  agentNameOf,
  isOneShotDone,
  ROUTINE_LIST_STRIP,
  routineName,
  routineScheduleLine,
  routineStatus,
} from "@/lib/routines/list";
import type { RoutineRecord } from "@/lib/routines/queries";
import { stripBars, whenText } from "@/lib/routines/row";
import { cn } from "@/lib/utils";

const BAR = {
  ok: "bg-(--status-online)",
  failed: "bg-(--status-danger)",
  skipped: "bg-(--status-away)",
  running: "animate-pulse bg-(--text-muted)/70",
  empty: "bg-(--bg-muted)",
} as const;

/** The last eight firings, oldest on the left; empty places stay short and grey. */
function ListRunStrip({ routine }: { routine: RoutineRecord }) {
  const { t } = useTranslation();
  const bars = stripBars(routine.recentRuns ?? []).slice(-ROUTINE_LIST_STRIP);
  return (
    <span
      aria-label={t("Last {{count}} runs", { count: bars.length })}
      className="flex h-4 w-12 shrink-0 items-center gap-[3px]"
      data-testid="run-strip"
      role="img"
    >
      {bars.map((bar, index) => (
        <span
          className={cn(
            "w-[3px] rounded-[1.5px]",
            BAR[bar.kind],
            bar.kind === "empty" ? "h-1" : "h-3",
          )}
          data-kind={bar.kind}
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed places, oldest first
          key={index}
          title={bar.startedAt ? whenText(bar.startedAt) : undefined}
        />
      ))}
    </span>
  );
}

function StatusIcon({
  kind,
}: {
  kind: ReturnType<typeof routineStatus>["kind"];
}) {
  const className = "size-3.5 shrink-0";
  switch (kind) {
    case "running":
      return (
        <IconLoader2
          aria-hidden="true"
          className={cn(className, "animate-spin")}
          stroke={1.75}
        />
      );
    case "failed":
      return (
        <IconAlertTriangle
          aria-hidden="true"
          className={className}
          stroke={1.75}
        />
      );
    case "skipped":
      return (
        <IconPlayerSkipForward
          aria-hidden="true"
          className={className}
          stroke={1.75}
        />
      );
    case "done":
      return (
        <IconCircleCheck
          aria-hidden="true"
          className={className}
          stroke={1.75}
        />
      );
    case "paused":
      return (
        <IconPlayerPause
          aria-hidden="true"
          className={className}
          stroke={1.75}
        />
      );
    default:
      return (
        <IconClock aria-hidden="true" className={className} stroke={1.75} />
      );
  }
}

/**
 * One routine on the approved list (#697): a 56px row with the agent's face, its name, when it runs
 * and who carries it out, the last eight firings, the situation, the switch, and a fixed 136px
 * column where the arrow gives way to Run now and the menu on hover.
 *
 * The list is a buttons-and-switch surface, not a link: opening the routine is the name button's
 * click, stretched over the row with `after:absolute`, so the switch and the two actions keep their
 * own clicks. On the phone the run strip and the situation leave (the column is the whole screen);
 * the panel, one tap away, carries both.
 */
export function RoutineListRow({
  bot,
  compact,
  enabledPending,
  menu,
  onEnabledChange,
  onOpen,
  onRunNow,
  routine,
  runPending,
  open,
  showConversation,
}: {
  bot: AgentProfile | undefined;
  /** The column is open: the strip goes (the situation stays), as the drawing says. */
  compact: boolean;
  enabledPending: boolean;
  menu: ReactNode;
  onEnabledChange: (next: boolean) => void;
  onOpen: () => void;
  onRunNow: () => void;
  routine: RoutineRecord;
  runPending: boolean;
  /** The routine whose panel is open, so its name says so to assistive technology. */
  open: boolean;
  /** A conversation that is not the agent's main one is named on the second line. */
  showConversation: boolean;
}) {
  const { t } = useTranslation();
  const name = routineName(routine);
  const status = routineStatus(routine);
  const botName = agentNameOf(bot);
  const conversation = routine.channel.gone
    ? t("Conversation deleted")
    : routine.channel.title === "New conversation"
      ? t("New conversation")
      : (routine.channel.title ?? t("Untitled conversation"));
  const schedule = routineScheduleLine(routine);
  return (
    <li
      className="group relative flex h-14 items-center gap-3 rounded-lg px-3 max-md:h-auto max-md:py-2.5 transition-colors hover:bg-(--bg-hover) focus-within:bg-(--bg-hover)"
      data-enabled={routine.enabled ? "true" : "false"}
      data-testid="routine-row"
    >
      {bot ? (
        <span
          aria-hidden="true"
          className={cn("shrink-0", routine.enabled ? "" : "opacity-50")}
        >
          <AgentFace
            imageUrl={bot.avatarImageUrl}
            name={bot.name}
            seed={bot.avatarSeed}
            size={32}
          />
        </span>
      ) : (
        <span
          aria-hidden="true"
          className="size-8 shrink-0 rounded-full bg-muted"
        />
      )}
      <div className="min-w-0 flex-1">
        <button
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn(
            "block max-w-full truncate text-left font-medium text-sm outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:underline",
            // Figma 141:346066: a paused routine reads in the faint grey, title and line under it.
            routine.enabled ? "text-(--text-strong)" : "text-(--text-faint)",
          )}
          onClick={onOpen}
          type="button"
        >
          {name}
        </button>
        <p
          className={cn(
            "truncate text-xs",
            routine.enabled ? "text-(--text-muted)" : "text-(--text-faint)",
          )}
          title={`${schedule} · ${botName}`}
        >
          {schedule} · {botName}
          {showConversation || routine.channel.gone ? (
            <> · {conversation}</>
          ) : null}
        </p>
        {/* Figma 200:108788: on the phone the situation is the third line, icon and words. */}
        <p
          className={cn(
            "mt-0.5 flex items-center gap-1 truncate text-xs md:hidden",
            status.tone,
          )}
          data-testid="routine-status-phone"
        >
          <StatusIcon kind={status.kind} />
          <span className="truncate">{status.text}</span>
        </p>
      </div>

      {compact ? null : (
        <span className="hidden shrink-0 md:flex">
          <ListRunStrip routine={routine} />
        </span>
      )}

      <span
        className={cn(
          "hidden w-[168px] shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-xs md:flex",
          // Figma 141:347646: with the column open the strip leaves, the situation stays.
          status.tone,
        )}
        data-testid="routine-status"
      >
        <StatusIcon kind={status.kind} />
        <span className="truncate">{status.text}</span>
      </span>

      {isOneShotDone(routine) ? null : (
        <Switch
          aria-label={t("Enable the routine scheduled {{schedule}}", {
            schedule,
            defaultValue: `Enable the routine scheduled ${routine.schedule}`,
          })}
          checked={routine.enabled}
          className="shrink-0"
          disabled={enabledPending}
          onCheckedChange={onEnabledChange}
        />
      )}

      {/*
       * The column never changes width: the arrow and the actions share the same 136px, so a row
       * does not jump when the pointer arrives. Below `md` there is only the arrow; the panel
       * carries Run now.
       */}
      <div
        className="relative w-7 shrink-0 md:w-[136px]"
        data-testid="routine-actions"
      >
        <span className="pointer-events-none absolute inset-0 flex items-center justify-end text-(--text-muted) transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
          <IconChevronRight
            aria-hidden="true"
            className="size-4"
            stroke={1.75}
          />
        </span>
        <span className="pointer-events-none absolute inset-0 hidden items-center justify-end gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 md:flex">
          <button
            className="inline-flex h-7 shrink-0 items-center gap-[5px] whitespace-nowrap rounded-md px-2 font-medium text-[12.5px] text-(--text-strong) outline-none transition-colors hover:bg-(--bg-selected) hover:text-(--text-brand) disabled:pointer-events-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-(--border-focus)"
            disabled={!routine.enabled || runPending}
            onClick={onRunNow}
            title={
              routine.enabled
                ? t(
                    "Runs it now, for real. The agent does the work and posts in the conversation.",
                  )
                : t("This routine is paused. Turn it on first.")
            }
            type="button"
          >
            {runPending ? (
              <IconLoader2
                aria-hidden="true"
                className="size-3.5 animate-spin"
                stroke={1.75}
              />
            ) : (
              <IconPlayerPlay
                aria-hidden="true"
                className="size-3.5"
                stroke={1.75}
              />
            )}
            {t("Run now")}
          </button>
          {menu}
        </span>
      </div>
    </li>
  );
}
