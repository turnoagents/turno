import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { discColor } from "@/components/agents/bot-turno-face";
import {
  CalendarBlock,
  CalendarGroupBlock,
  CalendarStack,
} from "@/components/calendar/event-block";
import i18n from "@/i18n";
import {
  clockText,
  dayKey,
  dayNumber,
  isToday,
  MIN_BLOCK_MINUTES,
  monthShort,
  weekdayShort,
} from "@/lib/calendar/date";
import { type PlacedItem, packDay, sortedForDay } from "@/lib/calendar/layout";
import type { CalendarItem } from "@/lib/calendar/types";
import { cn } from "@/lib/utils";

/** One hour of the ruler: 55 px matches the Figma grid (7:00–18:00 visible at 1440, 44 px cards with 11 px air). */
export const HOUR_HEIGHT = 55;

function byDay(items: readonly CalendarItem[]): Map<string, CalendarItem[]> {
  const map = new Map<string, CalendarItem[]>();
  for (const item of items) {
    const key =
      item.kind === "task" && item.date
        ? item.date.slice(0, 10)
        : item.start
          ? dayKey(new Date(item.start))
          : null;
    if (!key) continue;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

function hourLabel(hour: number): string {
  return clockText(new Date(2026, 0, 1, hour), i18n.language);
}

function itemKey(item: CalendarItem): string {
  return `${item.id}:${item.start ?? item.date ?? ""}`;
}

/** Short firings within a chip's height of one another, in one stack (#597). */
type CompactStack = { first: PlacedItem; items: PlacedItem[] };

function stackCompacts(
  placed: readonly PlacedItem[],
): Map<PlacedItem, CompactStack> {
  const byEntry = new Map<PlacedItem, CompactStack>();
  const compact = placed
    .filter((entry) => entry.compact)
    .sort((a, b) => a.start - b.start);
  let current: CompactStack | null = null;
  for (const entry of compact) {
    const previous = current?.items.at(-1);
    if (
      current &&
      previous &&
      entry.lanes === current.first.lanes &&
      entry.start - previous.start <= MIN_BLOCK_MINUTES
    ) {
      current.items.push(entry);
    } else {
      current = { first: entry, items: [entry] };
    }
    byEntry.set(entry, current);
  }
  return byEntry;
}

/** The line at the current time; a calendar keeps it moving without a reload. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const visible = () =>
      typeof document === "undefined" ||
      (document.visibilityState !== "hidden" && !document.hidden);
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (timer !== undefined || !visible()) return;
      timer = setInterval(() => setNow(new Date()), 60_000);
    };
    const stop = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (visible()) {
        setNow(new Date());
        start();
      } else {
        stop();
      }
    };
    start();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, []);
  return now;
}

/** The hour range the visible days need, always showing at least 7:00–19:00 as in the Figma grid. */
function hourRange(placed: readonly PlacedItem[]): {
  from: number;
  to: number;
} {
  if (placed.length === 0) return { from: 7, to: 19 };
  const first = Math.min(...placed.map((entry) => entry.start));
  const last = Math.max(...placed.map((entry) => entry.end));
  return {
    from: Math.min(7, Math.max(0, Math.floor(first / 60) - 1)),
    to: Math.max(19, Math.min(24, Math.ceil(last / 60) + 1)),
  };
}

/** Routines at the same minute, one card for all of them in Week and Month (#708). */
function groupByStart(
  placed: readonly PlacedItem[],
): Map<number, PlacedItem[]> {
  const groups = new Map<number, PlacedItem[]>();
  for (const entry of placed) {
    const list = groups.get(entry.start);
    if (list) list.push(entry);
    else groups.set(entry.start, [entry]);
  }
  return groups;
}

/**
 * The week and day grid: a column per day, an all-day band, and the hour ruler with the blocks
 * absolutely placed inside their day. A month has its own grid below.
 */
export function TimeGrid({
  days,
  groupSameTime = false,
  items,
  onOpenRoutine,
  onPickSlot,
  selectedId,
  slot,
}: {
  days: Date[];
  /** Week and month draw one card for routines at the same time; the day draws them side by side. */
  groupSameTime?: boolean;
  items: readonly CalendarItem[];
  onOpenRoutine?: (item: CalendarItem) => void;
  /** A click on an empty part of a day, with the minute of the click. */
  onPickSlot?: (day: Date, minutes: number) => void;
  selectedId?: string | null;
  /** The dashed card a new routine leaves at its day and time while the column is open. */
  slot?: { date: Date; minutes: number } | null;
}) {
  const { t } = useTranslation();
  const map = byDay(items);
  const columns = days.map((day) => {
    const list = map.get(dayKey(day)) ?? [];
    const allDay = list.filter(
      (item) =>
        item.allDay || item.summary || (!item.start && item.kind === "task"),
    );
    const timed = list.filter((item) => !allDay.includes(item));
    return {
      day,
      allDay,
      placed: packDay(timed),
    };
  });
  const now = useNow();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const range = hourRange(columns.flatMap((column) => column.placed));
  // Today's ruler reaches the current hour even when the last item was in the morning, so the
  // "now" line is never off the bottom of the grid.
  if (days.some((day) => isToday(day))) {
    range.to = Math.min(24, Math.max(range.to, Math.ceil(nowMinutes / 60) + 1));
  }
  const bodyHeight = (range.to - range.from) * HOUR_HEIGHT;
  const gridTemplate = `52px repeat(${days.length}, minmax(0, 1fr))`;
  const nowTop = ((nowMinutes - range.from * 60) / 60) * HOUR_HEIGHT;
  const showNow = nowMinutes >= range.from * 60 && nowMinutes <= range.to * 60;
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<string | null>(null);
  /*
   * Open at 7:00 so 7:00–18:00 fits on screen at 1440×900, matching the Figma frames.
   */
  useEffect(() => {
    const el = scrollRef.current;
    const key = `${range.from}:${range.to}`;
    if (!el || scrolledFor.current === key) return;
    const sevenTop = Math.max(0, (7 - range.from) * HOUR_HEIGHT - 16);
    el.scrollTop = sevenTop;
    scrolledFor.current = key;
  }, [range.from, range.to]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-(--bg-canvas)"
      data-testid="calendar-time-grid"
    >
      <div
        className="grid shrink-0 px-8"
        style={{ gridTemplateColumns: gridTemplate }}
      >
        {/* Clean corner above "Dia todo", matching the Figma grid. */}
        <div className="h-[52px] border-b border-(--border-default)" />
        {columns.map(({ day }, index) => {
          const weekend = day.getDay() === 0 || day.getDay() === 6;
          return (
            <div
              className={cn(
                "flex h-[52px] flex-col items-start border-b border-l border-(--border-default) pl-3 pt-[10px] pb-1.5",
                index === columns.length - 1 &&
                  "border-r border-(--border-default)",
                isToday(day) && "bg-(--bg-sunken)",
              )}
              key={dayKey(day)}
            >
              <span
                className={cn(
                  "font-medium text-[11px] uppercase leading-none",
                  isToday(day) ? "text-(--text-strong)" : "text-(--text-muted)",
                )}
              >
                {weekdayShort(day, i18n.language)}
              </span>
              {isToday(day) ? (
                <span className="-ml-1 mt-0.5 grid size-[26px] place-items-center rounded-full bg-(--action-primary) font-semibold text-[13px] text-(--action-on-primary) tabular-nums">
                  {dayNumber(day)}
                </span>
              ) : (
                <span
                  className={cn(
                    "mt-1 font-semibold text-[15px] leading-none tabular-nums",
                    weekend ? "text-(--text-muted)" : "text-(--text-strong)",
                  )}
                >
                  {dayNumber(day)}
                </span>
              )}
            </div>
          );
        })}

        <div className="flex min-h-[61px] items-start justify-end border-b border-(--border-default) pr-3 pt-2.5 text-right text-[11px] leading-[14px] text-(--text-faint)">
          {t("All day")}
        </div>
        {columns.map(({ day, allDay }, index) => (
          <div
            className={cn(
              "flex min-h-[61px] flex-col gap-1 border-b border-l border-(--border-default) px-1 py-1.5",
              index === columns.length - 1 &&
                "border-r border-(--border-default)",
              isToday(day) && "bg-(--bg-sunken)",
            )}
            key={`all:${dayKey(day)}`}
          >
            {allDay.map((item) => (
              <CalendarBlock
                item={item}
                key={itemKey(item)}
                onOpenRoutine={onOpenRoutine}
                variant="chip"
              />
            ))}
          </div>
        ))}
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-8"
        ref={scrollRef}
      >
        <div className="grid" style={{ gridTemplateColumns: gridTemplate }}>
          <div className="relative" style={{ height: bodyHeight }}>
            {Array.from(
              { length: range.to - range.from },
              (_, index) => range.from + index,
            ).map((hour) => (
              <span
                className={cn(
                  "absolute right-3 text-[11px] text-(--text-faint) tabular-nums",
                  hour === range.from ? "translate-y-0.5" : "-translate-y-1/2",
                )}
                key={hour}
                style={{ top: (hour - range.from) * HOUR_HEIGHT }}
              >
                {hourLabel(hour)}
              </span>
            ))}
          </div>
          {columns.map(({ day, placed }, index) => {
            const stacks = stackCompacts(placed);
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: the whole day is the target for a new routine; the events are the controls.
              <div
                className={cn(
                  "relative border-l border-(--border-default)",
                  index === columns.length - 1 &&
                    "border-r border-(--border-default)",
                  isToday(day) && "bg-(--bg-sunken)",
                )}
                key={`body:${dayKey(day)}`}
                onClick={(event) => {
                  if (!onPickSlot) return;
                  if ((event.target as HTMLElement).closest("button")) return;
                  const rect = event.currentTarget.getBoundingClientRect();
                  const y = Math.min(
                    bodyHeight,
                    Math.max(0, event.clientY - rect.top),
                  );
                  const raw = range.from * 60 + (y / HOUR_HEIGHT) * 60;
                  const minutes = Math.min(
                    23 * 60 + 30,
                    Math.round(raw / 30) * 30,
                  );
                  onPickSlot(day, minutes);
                }}
                onKeyDown={(event) => {
                  if (
                    !onPickSlot ||
                    (event.key !== "Enter" && event.key !== " ")
                  )
                    return;
                  event.preventDefault();
                  onPickSlot(day, 9 * 60);
                }}
                style={{ height: bodyHeight }}
              >
                {Array.from(
                  { length: range.to - range.from + 1 },
                  (_, idx) => range.from + idx,
                ).map((hour) => (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 border-t border-(--border-default)"
                    key={hour}
                    style={{ top: (hour - range.from) * HOUR_HEIGHT }}
                  />
                ))}
                {isToday(day) && showNow ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                    data-testid="calendar-now"
                    style={{ top: nowTop }}
                  >
                    <span className="-ml-1 size-2 rounded-full bg-(--status-danger)" />
                    <span className="h-[2px] flex-1 bg-(--status-danger)" />
                  </span>
                ) : null}
                {placed.map((entry) => {
                  const top =
                    ((entry.start - range.from * 60) / 60) * HOUR_HEIGHT + 1;
                  const geometry = {
                    top,
                    left: `calc(${(entry.lane / entry.lanes) * 100}% + 4px)`,
                    width: `calc(${100 / entry.lanes}% - 8px)`,
                  };
                  const sameTime = groupSameTime
                    ? (groupByStart(placed).get(entry.start) ?? [])
                    : [];
                  if (sameTime.length > 1) {
                    if (sameTime[0] !== entry) return null;
                    return (
                      <CalendarGroupBlock
                        className="absolute z-[1]"
                        items={sameTime.map((placedItem) => placedItem.item)}
                        key={`group:${entry.start}`}
                        onOpenRoutine={onOpenRoutine}
                        style={{
                          top,
                          left: 4,
                          width: "calc(100% - 8px)",
                          height: 44,
                        }}
                      />
                    );
                  }
                  if (entry.compact && entry.lanes > 1) {
                    const stack = stacks.get(entry);
                    if (stack && stack.items.length > 1) {
                      if (stack.first !== entry) return null;
                      const lanes = stack.items.map((item) => item.lane);
                      const lane = Math.min(...lanes);
                      const lastLane = Math.max(...lanes);
                      const width = ((lastLane - lane + 1) / entry.lanes) * 100;
                      return (
                        <CalendarStack
                          className="absolute z-[1]"
                          items={stack.items.map((item) => item.item)}
                          key={`stack:${entry.item.id}`}
                          style={{
                            top,
                            height: 24,
                            left: `calc(${(lane / entry.lanes) * 100}% + 4px)`,
                            width: `calc(${width}% - 8px)`,
                          }}
                        />
                      );
                    }
                  }
                  const height = Math.max(
                    44,
                    ((entry.end - entry.start) / 60) * HOUR_HEIGHT - 11,
                  );
                  return (
                    <CalendarBlock
                      item={entry.item}
                      key={itemKey(entry.item)}
                      onOpenRoutine={onOpenRoutine}
                      selected={
                        entry.item.id === selectedId ||
                        entry.item.routine?.id === selectedId
                      }
                      style={{ ...geometry, height }}
                      variant="grid"
                    />
                  );
                })}
                {slot && dayKey(slot.date) === dayKey(day) ? (
                  <div
                    className="pointer-events-none absolute inset-x-1 z-[2] flex flex-col justify-center gap-0.5 rounded-[8px] border-2 border-(--status-info) border-dashed bg-(--tint-info) px-2 py-1.5 text-xs"
                    data-slot="calendar-new-slot"
                    style={{
                      top:
                        ((slot.minutes - range.from * 60) / 60) * HOUR_HEIGHT +
                        1,
                      height: 44,
                    }}
                  >
                    <span className="font-medium text-(--status-info)">
                      + {t("New routine")}
                    </span>
                    <span className="truncate text-(--text-muted)">
                      {weekdayShort(day, i18n.language)},{" "}
                      {clockText(
                        new Date(
                          day.getFullYear(),
                          day.getMonth(),
                          day.getDate(),
                          Math.floor(slot.minutes / 60),
                          slot.minutes % 60,
                        ),
                        i18n.language,
                      )}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** The month cell's lines: one per item, or one for the routines at the same time (#708). */
function monthEntries(
  items: readonly CalendarItem[],
): { start: number; items: CalendarItem[]; group: boolean }[] {
  const entries: { start: number; items: CalendarItem[]; group: boolean }[] =
    [];
  for (const item of sortedForDay(items)) {
    const start = item.start
      ? new Date(item.start).getHours() * 60 + new Date(item.start).getMinutes()
      : -1;
    const existing =
      start >= 0 ? entries.find((entry) => entry.start === start) : undefined;
    if (existing) {
      existing.items.push(item);
      existing.group = true;
    } else {
      entries.push({ start, items: [item], group: false });
    }
  }
  return entries;
}

/**
 * The month: a Monday-first grid of six weeks. Each day keeps up to three lines at desktop width;
 * on a phone it keeps three dots and the number, and a tap opens the day view.
 */
export function MonthGrid({
  days,
  items,
  onOpenDay,
  onOpenRoutine,
}: {
  days: Date[];
  items: readonly CalendarItem[];
  onOpenDay: (day: Date) => void;
  onOpenRoutine?: (item: CalendarItem) => void;
}) {
  const map = byDay(items);
  const weekdays = days.slice(0, 7);
  const month =
    days[Math.floor(days.length / 2)]?.getMonth() ?? days[0]?.getMonth();

  return (
    <div
      className="mt-4 overflow-hidden rounded-xl border border-border bg-card"
      data-testid="calendar-month-grid"
    >
      <div className="grid grid-cols-7 border-b">
        {weekdays.map((day) => (
          <div
            className="px-2 py-1.5 text-xs text-muted-foreground uppercase"
            key={`head:${dayKey(day)}`}
          >
            {weekdayShort(day, i18n.language)}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day) => {
          const list = sortedForDay(map.get(dayKey(day)) ?? []);
          const outside = day.getMonth() !== month;
          return (
            <div
              className={cn(
                "relative min-h-16 border-l border-t p-1 sm:min-h-28 sm:p-1.5",
                outside && "bg-muted/20",
              )}
              key={dayKey(day)}
            >
              <button
                aria-label={new Intl.DateTimeFormat(i18n.language, {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                }).format(day)}
                className="absolute inset-0 z-0 rounded-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => onOpenDay(day)}
                type="button"
              />
              <div className="pointer-events-none relative z-10 flex flex-col gap-0.5">
                <span
                  className={cn(
                    "grid size-6 place-items-center rounded-full text-xs tabular-nums",
                    isToday(day)
                      ? "bg-primary font-semibold text-primary-foreground"
                      : outside
                        ? "text-muted-foreground/60"
                        : "text-foreground",
                  )}
                >
                  {dayNumber(day)}
                </span>

                {/* Desktop: up to three lines with face and title. */}
                <span className="hidden flex-col gap-0.5 sm:flex">
                  {monthEntries(list)
                    .slice(0, 3)
                    .map((entry) =>
                      entry.group ? (
                        <span
                          className="pointer-events-auto"
                          key={`group:${entry.start}`}
                        >
                          <CalendarGroupBlock
                            items={entry.items}
                            onOpenRoutine={onOpenRoutine}
                            variant="chip"
                          />
                        </span>
                      ) : (
                        <span
                          className="pointer-events-auto"
                          key={itemKey(entry.items[0] as CalendarItem)}
                        >
                          <CalendarBlock
                            item={entry.items[0] as CalendarItem}
                            onOpenRoutine={onOpenRoutine}
                            variant="chip"
                          />
                        </span>
                      ),
                    )}
                  {list.length > 3 ? (
                    <button
                      className="pointer-events-auto w-fit rounded px-1 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => onOpenDay(day)}
                      type="button"
                    >
                      +{list.length - 3}
                    </button>
                  ) : null}
                </span>

                {/* Phone: a dot per item, three at most, and the overflow count. */}
                <span className="flex items-center gap-1 sm:hidden">
                  {list.slice(0, 3).map((item) => (
                    <span
                      className="size-1.5 rounded-full"
                      key={`dot:${itemKey(item)}`}
                      style={{
                        backgroundColor: discColor(
                          item.agent?.avatarSeed ?? item.id,
                        ),
                      }}
                    />
                  ))}
                  {list.length > 3 ? (
                    <span className="text-xs text-muted-foreground">
                      +{list.length - 3}
                    </span>
                  ) : null}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The phone's week: a day section per day, with the same rows the list uses. */
export function AgendaList({
  days,
  items,
  onOpenRoutine,
}: {
  days: Date[];
  items: readonly CalendarItem[];
  onOpenRoutine?: (item: CalendarItem) => void;
}) {
  const { t } = useTranslation();
  const map = byDay(items);
  return (
    <div className="mt-4 flex flex-col gap-3" data-testid="calendar-agenda">
      {days.map((day) => {
        const list = sortedForDay(map.get(dayKey(day)) ?? []);
        return (
          <section
            className="overflow-hidden rounded-xl border border-border bg-card"
            key={dayKey(day)}
          >
            <header className="flex items-baseline gap-2 border-b px-4 py-2">
              <span
                className={cn(
                  "grid size-7 place-items-center rounded-full text-sm tabular-nums",
                  isToday(day)
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "",
                )}
              >
                {dayNumber(day)}
              </span>
              <span className="text-muted-foreground text-xs uppercase">
                {weekdayShort(day, i18n.language)} ·{" "}
                {monthShort(day, i18n.language)}
              </span>
            </header>
            {list.length === 0 ? (
              <p className="px-4 py-3 text-muted-foreground text-sm">
                {t("Nothing scheduled.")}
              </p>
            ) : (
              <ul className="divide-y">
                {list.map((item) => (
                  <li key={itemKey(item)}>
                    <CalendarBlock
                      item={item}
                      onOpenRoutine={onOpenRoutine}
                      variant="row"
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
