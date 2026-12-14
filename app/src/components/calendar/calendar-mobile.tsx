import {
  IconAlertTriangle,
  IconBell,
  IconChecklist,
  IconChevronRight,
  IconCircleCheck,
  IconClock,
  IconLayoutSidebar,
  IconPlayerPause,
  IconPlus,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { waitingOnYou } from "@/components/bot-profile/attention";
import i18n from "@/i18n";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  clockText,
  dayKey,
  dayNumber,
  formatTime,
  isToday,
  startOfDay,
} from "@/lib/calendar/date";
import type { CalendarItem } from "@/lib/calendar/types";
import { routineFailureSummary } from "@/lib/routines/failure-text";
import { cn } from "@/lib/utils";

function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function mobileDayHeading(day: Date, locale: string): string {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" })
    .format(day)
    .replace(/-feira$/i, "");
  const datePart = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
  }).format(day);
  return `${capitalize(weekday)}, ${datePart}`;
}

function weekdayNarrow(day: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "narrow" })
    .format(day)
    .toUpperCase();
}

function itemDayKeyOf(item: CalendarItem): string | null {
  if (item.kind === "task" && item.date) return item.date.slice(0, 10);
  if (item.start) return dayKey(new Date(item.start));
  return null;
}

function itemTitle(item: CalendarItem): string {
  return item.title || item.routine?.title || i18n.t("An agent");
}

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (timer !== undefined) return;
      timer = setInterval(() => setNow(new Date()), 60_000);
    };
    const stop = () => {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        setNow(new Date());
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  return now;
}

/**
 * The phone calendar (390 px, Figma frames 05 & 09): single-row header with Calendar, Today and
 * round +, a 7-day week strip, and the selected day's chronological agenda with the red "now" line.
 */
export function MobileDayAgenda({
  anchor,
  days,
  items,
  onNew,
  onOpenRoutine,
  onSelectDay,
  onToday,
  sheetOpen = false,
}: {
  anchor: Date;
  days: Date[];
  /** The new-routine/event sheet covers the agenda; the strip keeps no state dots behind it. */
  sheetOpen?: boolean;
  items: readonly CalendarItem[];
  onNew?: () => void;
  onOpenRoutine?: (item: CalendarItem) => void;
  onSelectDay: (day: Date) => void;
  onToday: () => void;
}) {
  const { t } = useTranslation();
  // The bell of the phone header (Figma 149:25993): what waits on the person, counted.
  const attention = useQuery(botAttentionQueryOptions());
  const waiting = (attention.data ?? []).reduce(
    (total, bot) => total + waitingOnYou(bot),
    0,
  );
  const now = useNow();
  const selectedKey = dayKey(anchor);

  const byDay = new Map<string, CalendarItem[]>();
  for (const item of items) {
    const key = itemDayKeyOf(item);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(item);
    else byDay.set(key, [item]);
  }

  const dayItems = byDay.get(selectedKey) ?? [];
  const allDay = dayItems.filter(
    (item) =>
      item.allDay || item.summary || (!item.start && item.kind === "task"),
  );
  const timed = dayItems
    .filter((item) => !allDay.includes(item))
    .sort(
      (a, b) =>
        (a.start ? Date.parse(a.start) : 0) -
        (b.start ? Date.parse(b.start) : 0),
    );

  const showNowLine = isToday(anchor);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const nowText = clockText(now, i18n.language);

  let nowInserted = false;
  const nowLine = (
    <div
      className="flex h-[14px] w-full shrink-0 items-center gap-1.5"
      data-testid="calendar-mobile-now"
      key="mobile-now-line"
    >
      <span className="w-[40px] shrink-0 text-right font-semibold text-[11px] text-(--text-danger) leading-[14px] tabular-nums">
        {nowText}
      </span>
      <span className="h-[2px] flex-1 bg-(--status-danger)" />
    </div>
  );

  let lastTime = "";

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-(--bg-canvas)"
      data-phone-own-header=""
      data-testid="calendar-mobile-agenda"
    >
      {/* Top row matching Figma celular-dia-claro-pt: 44px circular sidebar button, Calendar, Today, 44px round +. */}
      <div className="flex shrink-0 items-center gap-1 px-4 pt-1 pb-2">
        <button
          aria-label={t("Open navigation")}
          className="grid h-11 w-10 shrink-0 place-items-center rounded-full text-(--text-strong) transition-colors hover:bg-(--bg-hover)"
          data-slot="calendar-mobile-menu"
          onClick={() =>
            document
              .querySelector<HTMLButtonElement>('[data-slot="phone-menu"]')
              ?.click()
          }
          type="button"
        >
          <IconLayoutSidebar className="size-5" stroke={1.75} />
        </button>
        <h1 className="min-w-0 flex-1 truncate font-semibold text-[22px] text-(--text-strong) leading-normal">
          {t("Calendar")}
        </h1>
        <button
          className="flex h-8 shrink-0 items-center justify-center rounded-[8px] border border-(--border-default) bg-(--bg-canvas) px-3 font-medium text-[13px] text-(--text-strong) transition-colors hover:bg-(--bg-hover)"
          onClick={onToday}
          type="button"
        >
          {t("Today")}
        </button>
        <Link
          aria-label={t("Notifications")}
          className="relative grid h-11 w-10 shrink-0 place-items-center rounded-full text-(--text-strong) transition-colors hover:bg-(--bg-hover)"
          data-slot="calendar-mobile-bell"
          to="/bots"
        >
          <IconBell className="size-5" stroke={1.75} />
          {waiting > 0 ? (
            <span
              aria-hidden
              className="pointer-events-none absolute top-1 left-6 grid h-4 min-w-[17px] place-items-center rounded-full bg-(--text-danger) px-[5px] font-medium text-[11px] text-white leading-[14px] tabular-nums"
              data-slot="calendar-mobile-bell-count"
            >
              {waiting > 9 ? "9+" : waiting}
            </span>
          ) : null}
        </Link>
        {onNew ? (
          <button
            aria-label={t("New routine")}
            className="grid size-[44px] shrink-0 place-items-center rounded-full bg-(--action-primary) text-(--action-on-primary) transition-colors hover:bg-(--action-primary-hover)"
            data-slot="calendar-mobile-new"
            onClick={onNew}
            type="button"
          >
            <IconPlus className="size-5" stroke={2} />
          </button>
        ) : null}
      </div>

      {/* 7-day week strip */}
      <div
        className="flex shrink-0 gap-1 px-3 pb-2"
        data-testid="calendar-mobile-week-strip"
      >
        {days.map((day) => {
          const key = dayKey(day);
          const selected = key === selectedKey;
          const weekend = day.getDay() === 0 || day.getDay() === 6;
          const list = byDay.get(key) ?? [];
          const hasFailure = list.some((item) => item.status === "failed");
          const hasItems = list.length > 0;
          return (
            <button
              aria-current={selected ? "date" : undefined}
              className={cn(
                "flex h-14 min-w-0 flex-1 flex-col items-center gap-1 rounded-[10px] py-1.5 transition-colors",
                selected
                  ? "bg-(--action-primary) text-(--action-on-primary)"
                  : "hover:bg-(--bg-hover)",
              )}
              key={key}
              onClick={() => onSelectDay(startOfDay(day))}
              type="button"
            >
              <span
                className={cn(
                  "font-medium text-[11px] leading-none",
                  selected
                    ? "text-(--action-on-primary)"
                    : "text-(--text-muted)",
                )}
              >
                {weekdayNarrow(day, i18n.language)}
              </span>
              <span
                className={cn(
                  "font-semibold text-[15px] leading-none tabular-nums",
                  selected
                    ? "text-(--action-on-primary)"
                    : weekend
                      ? "text-(--text-muted)"
                      : "text-(--text-strong)",
                )}
              >
                {dayNumber(day)}
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "size-[5px] rounded-full",
                  sheetOpen
                    ? "opacity-0"
                    : selected
                      ? hasItems
                        ? "bg-(--action-on-primary)"
                        : "opacity-0"
                      : hasFailure
                        ? "bg-(--status-danger)"
                        : hasItems
                          ? "bg-(--text-faint)/50"
                          : "opacity-0",
                )}
              />
            </button>
          );
        })}
      </div>

      {/* Day agenda list */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-4 pt-2 pb-6">
        <p className="shrink-0 font-semibold text-[13px] text-(--text-strong) leading-4">
          {mobileDayHeading(anchor, i18n.language)}
        </p>

        {allDay.map((item) => {
          const title = itemTitle(item);
          const running = item.status === "running";
          const task = item.kind === "task";
          const label = task
            ? `${t("Deadline")} · ${title}`
            : running
              ? `${title} · ${t("running now")}`
              : item.summary && item.occurrenceCount
                ? `${title} · ${item.occurrenceCount}×`
                : title;
          return (
            <button
              className={cn(
                "flex w-full shrink-0 items-center gap-2 overflow-hidden rounded-[8px] px-2.5 py-2 text-left text-[13px] text-(--text-default) leading-4",
                running
                  ? "bg-(--tint-info)"
                  : task
                    ? "bg-(--bg-muted) font-medium"
                    : "border border-(--border-default) bg-(--bg-surface)",
              )}
              key={`${item.id}:${item.start ?? item.date ?? ""}`}
              onClick={() => item.routine && onOpenRoutine?.(item)}
              type="button"
            >
              {task ? (
                <IconChecklist className="size-4 shrink-0 text-(--text-muted)" />
              ) : (
                <AgentFace
                  imageUrl={item.agent?.avatarImageUrl}
                  name={item.agent?.name ?? ""}
                  seed={item.agent?.avatarSeed ?? item.id}
                  size={18}
                />
              )}
              <span className="min-w-0 flex-1 truncate">{label}</span>
            </button>
          );
        })}

        {timed.length === 0 && allDay.length === 0 ? (
          <p className="py-4 text-(--text-muted) text-sm">
            {t("Nothing scheduled.")}
          </p>
        ) : (
          <>
            {timed.map((item) => {
              const startDate = item.start ? new Date(item.start) : null;
              const startMins = startDate
                ? startDate.getHours() * 60 + startDate.getMinutes()
                : 0;
              const timeStr = item.start
                ? formatTime(item.start, i18n.language)
                : "";
              const showTime = timeStr !== lastTime;
              lastTime = timeStr;

              const insertNowBefore =
                showNowLine && !nowInserted && startMins > nowMinutes;
              if (insertNowBefore) nowInserted = true;

              const paused = Boolean(
                item.paused || item.routine?.enabled === false,
              );
              const failed = item.status === "failed";
              const scheduled =
                !paused &&
                item.kind === "routine" &&
                item.status === "scheduled";
              const summary = item.run?.summary ?? item.lastRun?.summary;
              const failReason = failed
                ? routineFailureSummary(summary, i18n.language)
                : null;
              const doneSuffix =
                item.run?.summary ??
                (item.run?.source === "trigger" ? t("by trigger") : null);
              const statusLabel = failed
                ? failReason
                  ? `${t("Failed", { context: "calendar" })}: ${failReason}`
                  : t("Failed", { context: "calendar" })
                : paused
                  ? t("Paused, didn't run")
                  : item.status === "succeeded"
                    ? doneSuffix
                      ? `${t("Done", { context: "calendar" })} · ${doneSuffix}`
                      : t("Done", { context: "calendar" })
                    : t("Scheduled", { context: "calendar" });

              return (
                <div
                  className="flex w-full shrink-0 flex-col gap-1.5"
                  key={`${item.id}:${item.start ?? ""}`}
                >
                  {insertNowBefore ? nowLine : null}
                  <div className="flex w-full items-start gap-2.5">
                    <span className="w-[40px] shrink-0 pt-0.5 text-right font-medium text-[12px] text-(--text-muted) tabular-nums">
                      {showTime ? timeStr : ""}
                    </span>
                    <button
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-[10px] px-3 py-2.5 text-left transition-colors",
                        failed
                          ? "bg-(--tint-danger)"
                          : scheduled
                            ? "border border-(--border-strong) border-dashed bg-(--bg-surface)"
                            : paused
                              ? "border border-(--border-default) border-dashed bg-(--bg-surface) opacity-70"
                              : "border border-(--border-default) bg-(--bg-surface)",
                      )}
                      onClick={() => item.routine && onOpenRoutine?.(item)}
                      type="button"
                    >
                      <AgentFace
                        imageUrl={item.agent?.avatarImageUrl}
                        name={item.agent?.name ?? ""}
                        seed={item.agent?.avatarSeed ?? item.id}
                        size={24}
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium text-[14px] text-(--text-strong) leading-[18px]">
                          {itemTitle(item)}
                        </span>
                        <span className="flex min-w-0 items-center gap-1">
                          {failed ? (
                            <IconAlertTriangle className="size-3 shrink-0 text-(--status-danger)" />
                          ) : paused ? (
                            <IconPlayerPause className="size-3 shrink-0 text-(--text-muted)" />
                          ) : item.status === "succeeded" ? (
                            <IconCircleCheck className="size-3 shrink-0 text-(--text-success)" />
                          ) : (
                            <IconClock className="size-3 shrink-0 text-(--text-muted)" />
                          )}
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-[12px] leading-[14px]",
                              failed
                                ? "text-(--text-danger)"
                                : "text-(--text-muted)",
                            )}
                          >
                            {statusLabel}
                          </span>
                        </span>
                      </span>
                      <IconChevronRight className="size-3.5 shrink-0 text-(--text-muted)" />
                    </button>
                  </div>
                </div>
              );
            })}
            {showNowLine && !nowInserted ? nowLine : null}
          </>
        )}
      </div>
    </div>
  );
}
