import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconChecklist,
  IconCircleCheck,
  IconClock,
  IconHistory,
  IconPencil,
  IconPlayerPause,
  IconPlayerPlay,
  IconRepeat,
  IconX,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { discColor } from "@/components/agents/bot-turno-face";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import i18n from "@/i18n";
import {
  clockText,
  dayKey,
  formatTime,
  formatTimeRange,
  spanOf,
  startOfDay,
} from "@/lib/calendar/date";
import { calendarKeys } from "@/lib/calendar/queries";
import type { CalendarItem } from "@/lib/calendar/types";
import { relativeTime } from "@/lib/relative-time";
import { routineFailureSummary } from "@/lib/routines/failure-text";
import { scheduleText } from "@/lib/routines/form";
import {
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import { durationText } from "@/lib/routines/row";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const STATUS_TEXT: Record<string, string> = {
  scheduled: "Scheduled",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  running: "Running",
  waiting: "Waiting for you",
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  open: "Open",
  done: "Done",
  resolved: "Resolved",
  ready_for_review: "Ready for review",
  needs_input: "Needs input",
  working: "Working",
};

function statusText(status: string | null | undefined): string | null {
  if (!status) return null;
  const label = STATUS_TEXT[status];
  return label ? i18n.t(label) : status;
}

function agentColor(item: CalendarItem): string {
  return discColor(item.agent?.avatarSeed ?? item.id);
}

function tint(color: string): string {
  return `color-mix(in srgb, ${color} 18%, var(--card))`;
}

function titleOf(item: CalendarItem): string {
  return item.title || item.routine?.title || i18n.t("An agent");
}

/** A day in words, for the popover: "segunda-feira, 18 de novembro". */
export function dayLabel(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);
}

/**
 * One thing on the calendar. The button is the whole block and the popover is its action sheet:
 * who, when, the recurrence, the last result and the two things a person does from a calendar,
 * pause/resume and edit the routine.
 *
 * `grid` is absolutely positioned by the caller (top/height/left/width in its style); `chip` is the
 * all-day and month cell line; `row` is the agenda on a phone. The face is 16–20 px, as the block
 * has room for, and the colour is the agent's own disc colour.
 */
export function CalendarBlock({
  item,
  variant,
  style,
  className,
  onOpenRoutine,
  selected = false,
}: {
  item: CalendarItem;
  variant: "grid" | "chip" | "row";
  /** The grid's own geometry; ignored by chip and row. */
  style?: React.CSSProperties;
  className?: string;
  /** Stay in the Calendar: open the routine in the side column (#708). */
  onOpenRoutine?: (item: CalendarItem) => void;
  selected?: boolean;
}) {
  const { t } = useTranslation();
  const title = titleOf(item);
  const failedRun =
    item.kind === "run" && item.status === "failed" ? item.run : null;
  // 24 px is where BotTurnoFace draws the whole family: head, brows, accessory and badge.
  const faceSize = 24;
  const compact =
    !item.allDay && item.start ? spanOf(item)?.compact === true : false;
  const time =
    item.allDay || !item.start
      ? t("All day")
      : variant === "grid" || compact
        ? formatTime(item.start, i18n.language)
        : formatTimeRange(item.start, item.end, i18n.language);
  // "Scheduled" is the routine's own state, already said by the recurrence; it is not a result.
  const status =
    item.kind === "routine" && item.status === "scheduled"
      ? null
      : statusText(item.status);
  const paused = Boolean(item.paused || item.routine?.enabled === false);
  const last = lastResult(item);
  const summaryTime = item.summary
    ? item.recurrence
      ? t("Every {{minutes}} min", { minutes: item.recurrence.everyMinutes })
      : t("Several runs")
    : time;

  const stateLabel = paused
    ? t("Paused, didn't run")
    : item.status === "succeeded"
      ? t("Done", { context: "calendar" })
      : item.status === "failed"
        ? t("Failed", { context: "calendar" })
        : item.kind === "routine"
          ? t("Scheduled", { context: "calendar" })
          : (status ?? t("Scheduled", { context: "calendar" }));
  const stateIcon =
    item.status === "failed" ? (
      <IconAlertTriangle className="size-3 shrink-0 text-(--status-danger)" />
    ) : paused ? (
      <IconPlayerPause className="size-3 shrink-0 text-(--text-muted)" />
    ) : item.status === "succeeded" ? (
      <IconCircleCheck className="size-3 shrink-0 text-(--text-success)" />
    ) : (
      <IconClock className="size-3 shrink-0 text-(--text-muted)" />
    );
  const chipLabel =
    item.kind === "task"
      ? `${t("Deadline")} · ${title}`
      : item.status === "running"
        ? `${title} · ${t("now")}`
        : item.summary && item.occurrenceCount
          ? `${title} · ${item.occurrenceCount}×`
          : title;
  const content =
    variant === "grid" ? (
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn("shrink-0", paused && "opacity-50")}>
            <AgentFace
              imageUrl={item.agent?.avatarImageUrl}
              name={item.agent?.name ?? ""}
              seed={item.agent?.avatarSeed ?? item.id}
              size={16}
            />
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate font-medium text-[12px] leading-tight",
              paused ? "text-(--text-muted)" : "text-(--text-strong)",
            )}
          >
            {title}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1">
          {stateIcon}
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[11px] leading-tight",
              item.status === "failed"
                ? "text-(--text-danger)"
                : "text-(--text-muted)",
            )}
          >
            {time} · {stateLabel}
          </span>
        </span>
      </span>
    ) : variant === "chip" ? (
      <>
        {item.kind === "task" ? (
          <IconChecklist className="size-3 shrink-0 text-(--text-muted)" />
        ) : (
          <AgentFace
            imageUrl={item.agent?.avatarImageUrl}
            name={item.agent?.name ?? ""}
            seed={item.agent?.avatarSeed ?? item.id}
            size={14}
          />
        )}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[11px] text-(--text-default)",
            item.kind === "task" && "font-medium",
          )}
        >
          {item.kind === "task" ? (
            <>
              <span>{t("Deadline")} · </span>
              <span>{title}</span>
            </>
          ) : (
            chipLabel
          )}
        </span>
      </>
    ) : (
      <>
        <AgentFace
          imageUrl={item.agent?.avatarImageUrl}
          name={item.agent?.name ?? ""}
          seed={item.agent?.avatarSeed ?? item.id}
          size={faceSize}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm">{title}</span>
          <span className="truncate text-muted-foreground text-xs">
            {summaryTime}
            {item.agent ? ` · ${item.agent.name}` : ""}
          </span>
        </span>
        {paused ? (
          <span className="shrink-0 text-muted-foreground text-xs">
            {t("Paused")}
          </span>
        ) : status ? (
          <span
            className={cn(
              "shrink-0 text-xs",
              item.status === "failed"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {status}
          </span>
        ) : null}
      </>
    );

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className={cn(
              "text-left outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring",
              variant === "grid" &&
                "absolute flex flex-col justify-center overflow-hidden rounded-[8px] border border-(--border-default) bg-(--bg-surface) px-2 py-1.5 text-xs leading-tight hover:shadow-xs",
              variant === "chip" &&
                cn(
                  "flex h-[22px] w-full min-w-0 items-center gap-[5px] overflow-hidden rounded-[6px] pl-1.5 pr-2 text-[11px]",
                  item.status === "running"
                    ? "bg-(--tint-info)"
                    : item.kind === "task"
                      ? "bg-(--bg-muted)"
                      : "border border-(--border-default) bg-(--bg-surface) hover:bg-(--bg-hover)",
                ),
              variant === "row" &&
                "flex w-full items-center gap-2.5 px-4 py-2.5 hover:bg-muted/40",
              paused && "border-dashed border-(--border-default) opacity-70",
              item.kind === "routine" &&
                item.status === "scheduled" &&
                "border-dashed border-(--border-strong)",
              item.status === "failed" &&
                "border-(--status-danger)/30 bg-(--tint-danger)",
              selected && "border-2 border-(--border-focus)",
              className,
            )}
            style={style}
            onClick={(event) => event.stopPropagation()}
            title={variant === "grid" || variant === "chip" ? title : undefined}
            type="button"
          />
        }
      >
        {content}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={
          failedRun
            ? "w-[20rem] max-w-[calc(100vw-2rem)] gap-0 rounded-[12px] border border-(--border-default) bg-(--bg-surface) p-0 text-(--text-default) shadow-[0_12px_32px_rgba(26,26,38,0.14)]"
            : "w-[26rem] max-w-[calc(100vw-2rem)]"
        }
        side={failedRun ? "right" : "bottom"}
        sideOffset={failedRun ? 8 : 4}
      >
        {failedRun ? (
          <FailureBody
            item={item}
            onOpenRoutine={onOpenRoutine}
            title={title}
          />
        ) : (
          <>
            <PopoverHeader className="gap-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                <span>
                  {t(
                    item.kind === "task"
                      ? "Task"
                      : item.kind === "run"
                        ? "Run"
                        : "Routine",
                  )}
                </span>
                {status ? <span>· {status}</span> : null}
                {paused ? <span>· {t("Paused")}</span> : null}
              </span>
              <PopoverTitle className="text-base leading-snug">
                {title}
              </PopoverTitle>
            </PopoverHeader>

            <div className="flex flex-col gap-3 text-sm">
              <div className="flex items-start gap-2">
                <IconClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  {item.start
                    ? `${dayLabel(startOfDay(new Date(item.start)), i18n.language)} · ${time}`
                    : item.date
                      ? `${dayLabel(new Date(`${item.date.slice(0, 10)}T12:00:00`), i18n.language)} · ${t("Deadline")}`
                      : time}
                </span>
              </div>

              {item.summary ? (
                <div className="flex items-start gap-2">
                  <IconRepeat className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    {item.recurrence
                      ? t("Every {{minutes}} min", {
                          minutes: item.recurrence.everyMinutes,
                        })
                      : t("Several runs")}
                    {item.occurrenceCount
                      ? ` · ${t("{{count}} runs in this range", {
                          count: item.occurrenceCount,
                        })}`
                      : ""}
                  </span>
                </div>
              ) : item.routine ? (
                <div className="flex items-start gap-2">
                  <IconRepeat className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    {scheduleText(item.routine.schedule)}
                  </span>
                </div>
              ) : null}

              <div className="flex items-center gap-2">
                <AgentFace
                  imageUrl={item.agent.avatarImageUrl}
                  name={item.agent.name}
                  seed={item.agent.avatarSeed}
                  size={32}
                />
                <span className="min-w-0 truncate font-medium">
                  {item.agent.name}
                </span>
              </div>

              {last ? (
                <div className="flex items-start gap-2">
                  <IconHistory className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span>
                      <span className="font-medium">{t("Last result")}</span>{" "}
                      <span className="text-muted-foreground">
                        {statusText(last.status)}
                        {last.at ? ` · ${relativeTime(last.at)}` : ""}
                      </span>
                    </span>
                    {last.summary ? (
                      <p className="line-clamp-3 text-muted-foreground text-xs">
                        {routineFailureSummary(last.summary, i18n.language)}
                      </p>
                    ) : null}
                    {runHref(item) ? (
                      <a
                        className="inline-flex w-fit items-center gap-1 text-xs underline underline-offset-2"
                        href={runHref(item) as string}
                      >
                        {t("See the run")}
                        <IconArrowUpRight className="size-3" />
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2 border-t pt-3">
              {item.routine ? <ToggleRoutine item={item} /> : null}
              {item.routine ? <RunRoutineNow item={item} /> : null}
              {item.routine ? (
                onOpenRoutine ? (
                  <Button
                    onClick={() => onOpenRoutine(item)}
                    size="sm"
                    variant="ghost"
                  >
                    <IconPencil />
                    {t("Open routine")}
                  </Button>
                ) : (
                  <Button
                    render={(props) => (
                      <Link
                        {...props}
                        params={{ agentId: item.agent.id }}
                        to="/bots/$agentId/routines"
                      />
                    )}
                    size="sm"
                    variant="ghost"
                  >
                    <IconPencil />
                    {t("Edit routine")}
                  </Button>
                )
              ) : null}
              {item.kind === "task" ? (
                item.href ? (
                  <Button
                    render={<a href={item.href} />}
                    size="sm"
                    variant="ghost"
                  >
                    {t("Open task")}
                    <IconArrowUpRight />
                  </Button>
                ) : (
                  <Button
                    render={(props) => (
                      <Link
                        {...props}
                        search={{ card: item.task?.boardItemId }}
                        to="/tasks/board"
                      />
                    )}
                    size="sm"
                    variant="ghost"
                  >
                    {t("Open task")}
                    <IconArrowUpRight />
                  </Button>
                )
              ) : null}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The failed-run overlay of the week board (#708 r7): the failure, the next firing and the three
 * actions, in the 320 px card of the frame instead of the generic event sheet. */
function FailureBody({
  item,
  onOpenRoutine,
  title,
}: {
  item: CalendarItem;
  onOpenRoutine?: (item: CalendarItem) => void;
  title: string;
}) {
  const { t } = useTranslation();
  const locale = i18n.language || "pt-BR";
  const start = item.start ? new Date(item.start) : new Date();
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "short",
  })
    .format(start)
    .replace(/-feira/gi, "");
  const date = `${day.charAt(0).toUpperCase()}${day.slice(1)}`;
  const clock = item.start ? formatTime(item.start, locale) : "";
  const duration = item.run
    ? durationText(item.run.startedAt, item.run.finishedAt)
    : null;
  const reason = routineFailureSummary(item.run?.summary, locale);
  const next = item.routine?.nextRunAt
    ? failureNext(item.routine.nextRunAt, locale)
    : null;
  const href = runHref(item);
  return (
    <div className="flex flex-col gap-3 px-4 py-[14px]">
      <div className="flex items-center gap-2.5">
        <AgentFace
          imageUrl={item.agent.avatarImageUrl}
          name={item.agent.name}
          seed={item.agent.avatarSeed}
          size={28}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <PopoverTitle className="truncate font-semibold text-[14px] leading-[17px] text-(--text-strong)">
            {title}
          </PopoverTitle>
          <span className="truncate text-[12px] leading-[15px] text-(--text-muted)">
            {date} · {clock} · {item.agent.name}
          </span>
        </div>
        <PopoverClose
          aria-label={t("Close")}
          className="grid size-7 shrink-0 place-items-center rounded-[8px] text-(--text-muted) outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
        >
          <IconX size={16} />
        </PopoverClose>
      </div>
      <div className="flex items-start gap-2 rounded-[8px] bg-(--tint-danger) p-2.5">
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-(--text-danger)" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-[12px] leading-[15px]">
          <span className="font-medium text-(--text-danger)">
            {duration
              ? t("Failed after {{duration}}", { duration })
              : t("Failed")}
          </span>
          {reason ? (
            <span className="text-(--text-default)">{reason}</span>
          ) : null}
        </div>
      </div>
      {next ? (
        <div className="flex items-center gap-1.5 text-[12px] text-(--text-muted) leading-[15px]">
          <IconClock className="size-3.5 shrink-0" />
          <span className="truncate">
            {t("Next: {{when}}", { when: next })}
          </span>
        </div>
      ) : null}
      <div className="flex items-center gap-2">
        {href ? (
          <Button
            className="h-8 gap-1.5 rounded-[8px] px-3 font-medium text-[13px]"
            render={<a href={href} />}
            size="sm"
            variant="outline"
          >
            {t("See the run")}
          </Button>
        ) : null}
        <span aria-hidden="true" className="w-[10px] shrink-0" />
        <RunRoutineNow item={item} label={t("Run again")} />
      </div>
      <button
        className="self-start text-left font-medium text-[12px] leading-[15px] text-(--text-muted) outline-none hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onOpenRoutine?.(item)}
        type="button"
      >
        {t("Open routine")}
      </button>
    </div>
  );
}

function failureNext(iso: string, locale: string): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(at)) / 86_400_000);
  const relative = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
  }).format(-days, "day");
  const clock = clockText(at, locale);
  return `${relative} ${locale.startsWith("pt") ? "às" : "at"} ${clock}`;
}

/** The routine's conversation is the run's record; the server's own `href` wins when it comes. */
function runHref(item: CalendarItem): string | null {
  if (item.href) return item.href;
  if (item.routine?.channelId)
    return `/channel/${encodeURIComponent(item.routine.channelId)}`;
  if (item.task?.channelId)
    return `/channel/${encodeURIComponent(item.task.channelId)}`;
  return null;
}

/** The latest result, whichever shape carried it: a past run or the routine's `lastRun`. */
function lastResult(
  item: CalendarItem,
): { status?: string; at?: string | null; summary?: string | null } | null {
  if (item.run) {
    return {
      status: item.run.status,
      at: item.run.startedAt,
      summary: item.run.summary,
    };
  }
  if (item.lastRun) {
    return {
      status: item.lastRun.status,
      at: item.lastRun.finishedAt,
      summary: item.lastRun.summary,
    };
  }
  return null;
}

/** Pause or resume the routine behind the block, then refresh the calendar. */
function ToggleRoutine({ item }: { item: CalendarItem }) {
  const { t } = useTranslation();
  const toggle = useMutation({
    ...setRoutineEnabledMutationOptions(queryClient),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
  const routine = item.routine;
  if (!routine) return null;
  const paused = item.paused || routine.enabled === false;
  return (
    <Button
      disabled={toggle.isPending}
      onClick={() => toggle.mutate({ id: routine.id, enabled: paused })}
      size="sm"
      variant="outline"
    >
      {paused ? <IconPlayerPlay /> : <IconPlayerPause />}
      {paused ? t("Resume") : t("Pause")}
    </Button>
  );
}

/** The second action of the popover: run it now, then read the calendar again. */
function RunRoutineNow({
  item,
  label,
}: {
  item: CalendarItem;
  label?: string;
}) {
  const { t } = useTranslation();
  const runNow = useMutation({
    ...runRoutineNowMutationOptions(queryClient),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
  const routine = item.routine;
  if (!routine) return null;
  return (
    <Button
      className={
        label
          ? // The failure popover's primary button (Figma 147:19667): 32 tall, 13 px, 16 px icon.
            "h-8 gap-1.5 rounded-[8px] pr-3 pl-2.5 font-medium text-[13px] bg-(--action-primary) text-(--action-on-primary) hover:bg-(--action-primary-hover) [&_svg]:size-4"
          : undefined
      }
      disabled={runNow.isPending}
      onClick={() => runNow.mutate(routine.id)}
      size="sm"
      style={
        label
          ? {
              backgroundColor: "var(--action-primary)",
              color: "var(--action-on-primary)",
            }
          : undefined
      }
      variant={label ? "default" : "outline"}
    >
      <IconPlayerPlay />
      {label ?? t("Run now")}
    </Button>
  );
}

/**
 * Two or more routines at the same minute, drawn as one card (#708): the count, how many failed,
 * and the faces stacked. Week and Month use it; the Day keeps one block per routine.
 */
export function CalendarGroupBlock({
  items,
  onOpenRoutine,
  style,
  className,
  variant = "grid",
}: {
  items: readonly CalendarItem[];
  onOpenRoutine?: (item: CalendarItem) => void;
  style?: React.CSSProperties;
  className?: string;
  variant?: "grid" | "chip";
}) {
  const { t } = useTranslation();
  const first = items[0];
  if (!first || items.length < 2) return null;
  const failed = items.filter((item) => item.status === "failed").length;
  const label = t("{{count}} routines", { count: items.length });
  const faces = items.slice(0, 3);
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className={cn(
              "flex min-w-0 flex-col justify-center gap-0.5 overflow-hidden rounded-lg border border-(--border-default) bg-card px-2 py-1.5 text-left shadow-xs hover:bg-muted/50",
              className,
            )}
            onClick={(event) => event.stopPropagation()}
            style={style}
            title={items.map(titleOf).join(" · ")}
            type="button"
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="flex shrink-0 items-center">
            {faces.map((item, index) => (
              <span
                className={index === 0 ? "relative" : "relative -ms-1.5"}
                key={item.id}
              >
                <AgentFace
                  imageUrl={item.agent.avatarImageUrl}
                  name={item.agent.name}
                  seed={item.agent.avatarSeed}
                  size={variant === "chip" ? 16 : 16}
                />
              </span>
            ))}
          </span>
          <span className="min-w-0 truncate font-medium text-[12px]">
            {label}
          </span>
        </span>
        {failed > 0 ? (
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <IconAlertTriangle className="size-3 shrink-0 text-destructive" />
            {t("{{count}} failed", { count: failed })}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <PopoverHeader>
          <PopoverTitle>{label}</PopoverTitle>
        </PopoverHeader>
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id}>
              <button
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
                onClick={() => onOpenRoutine?.(item)}
                type="button"
              >
                <AgentFace
                  imageUrl={item.agent.avatarImageUrl}
                  name={item.agent.name}
                  seed={item.agent.avatarSeed}
                  size={22}
                />
                <span className="min-w-0 flex-1 truncate">{titleOf(item)}</span>
                {item.status === "failed" ? (
                  <span className="shrink-0 text-destructive text-xs">
                    {t("Failed")}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Several short firings at nearly the same time, drawn as one chip with "+N" (#597).
 *
 * A five-minute routine drew one 24 px chip per firing, each with a face and a lane of its own:
 * on a phone the day became a column of overlapping faces, and at 1440 the faces were too narrow
 * to read. The group keeps the first face and says how many more there are; opening it lists each
 * firing with its time, and the group is given a minimum width so the "+N" is never clipped.
 */
export function CalendarStack({
  items,
  style,
  className,
}: {
  items: readonly CalendarItem[];
  /** The grid's geometry: top/left/width, and the minimum width of the chip. */
  style?: React.CSSProperties;
  className?: string;
}) {
  const { t } = useTranslation();
  const first = items[0];
  if (!first || items.length < 2) return null;
  const color = agentColor(first);
  const time = first.start ? formatTime(first.start, i18n.language) : "";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className={cn(
              "flex min-w-0 items-center gap-1.5 overflow-hidden rounded-md border-l-[3px] px-1.5 py-1 text-xs hover:bg-muted/60",
              className,
            )}
            style={{
              ...style,
              borderLeftColor: color,
              backgroundColor: tint(color),
              minWidth: 72,
            }}
            title={items.map(titleOf).join(" · ")}
            type="button"
          />
        }
      >
        <AgentFace
          imageUrl={first.agent?.avatarImageUrl}
          name={first.agent?.name ?? ""}
          seed={first.agent?.avatarSeed ?? first.id}
          size={24}
        />
        <span className="truncate font-medium">+{items.length - 1}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)]">
        <PopoverHeader>
          <PopoverTitle>
            {t("{{count}} at {{time}}", { count: items.length, time })}
          </PopoverTitle>
        </PopoverHeader>
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li className="flex items-center gap-2 text-sm" key={item.id}>
              <AgentFace
                imageUrl={item.agent?.avatarImageUrl}
                name={item.agent?.name ?? ""}
                seed={item.agent?.avatarSeed ?? item.id}
                size={24}
              />
              <span className="min-w-0 flex-1 truncate">{titleOf(item)}</span>
              <span className="shrink-0 text-muted-foreground text-xs">
                {item.start ? formatTime(item.start, i18n.language) : ""}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The key a day cell looks items up by. */
export function itemDayKey(item: CalendarItem): string | null {
  if (item.kind === "task" && item.date) return item.date.slice(0, 10);
  if (item.start) return dayKey(new Date(item.start));
  return null;
}
