import {
  IconCalendarEvent,
  IconChevronLeft,
  IconChevronRight,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  AgendaList,
  MonthGrid,
  TimeGrid,
} from "@/components/calendar/calendar-grid";
import { MobileDayAgenda } from "@/components/calendar/calendar-mobile";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import {
  endOfDay,
  rangeFor,
  rangeLabel,
  shiftAnchor,
  startOfDay,
} from "@/lib/calendar/date";
import { browserTimezone, calendarQueryOptions } from "@/lib/calendar/queries";
import { threeDayWindow } from "@/lib/calendar/three-day";
import type {
  CalendarAgent,
  CalendarItem,
  CalendarMode,
} from "@/lib/calendar/types";
import type { RoutineDraft } from "@/lib/routines/form";
import { cn } from "@/lib/utils";

export const CALENDAR_MODES: readonly { id: CalendarMode; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "workweek", label: "Work week" },
  { id: "month", label: "Month" },
];

/** A phone opens on one day: a seven-column grid is not a phone's shape. */
export function initialMode(): CalendarMode {
  if (typeof window === "undefined") return "week";
  return window.matchMedia?.("(min-width: 640px)").matches ? "week" : "day";
}

/**
 * Whether the calendar is on a phone-width window (#597).
 *
 * The page can open on a wide window and be narrowed afterwards (the app at 1440, resized to 390),
 * where the mode chosen at mount was never re-read. Watched here so the page can leave Week and
 * Work week before they are squeezed.
 */
/**
 * The mode a phone shows: Week and Work week become the Day, chosen before they are squeezed.
 * The Week stays available as the list the view already draws below `lg`; this only picks the
 * opening mode (#597).
 */
export function modeForWidth(
  mode: CalendarMode,
  narrow: boolean,
): CalendarMode {
  return narrow && (mode === "week" || mode === "workweek") ? "day" : mode;
}

export function useNarrowCalendar(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(max-width: 639px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return narrow;
}

/** The calendar's controls, on the page's compact line beside New routine. */
export function CalendarToolbar({
  anchor,
  days: givenDays,
  mode,
  onAnchorChange,
  onShift,
}: {
  anchor: Date;
  /** The 3-day window while the column is open; absent means the mode's own range. */
  days?: Date[];
  mode: CalendarMode;
  onAnchorChange: (date: Date) => void;
  /** Moves one day, not one period, while the column is open. */
  onShift?: (direction: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const range = rangeFor(mode, anchor);
  const days = givenDays ?? range.days;
  return (
    <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2">
      <Button
        className="h-8 rounded-[8px] px-3 text-[13px] font-medium"
        onClick={() => onAnchorChange(startOfDay(new Date()))}
        size="sm"
        variant="outline"
      >
        {t("Today")}
      </Button>
      <div className="flex items-center gap-1">
        <Button
          aria-label={t("Previous")}
          className="size-7 rounded-full"
          onClick={() =>
            onShift
              ? onShift(-1)
              : onAnchorChange(shiftAnchor(mode, anchor, -1))
          }
          size="icon"
          variant="ghost"
        >
          <IconChevronLeft className="size-4" />
        </Button>
        <Button
          aria-label={t("Next")}
          className="size-7 rounded-full"
          onClick={() =>
            onShift ? onShift(1) : onAnchorChange(shiftAnchor(mode, anchor, 1))
          }
          size="icon"
          variant="ghost"
        >
          <IconChevronRight className="size-4" />
        </Button>
      </div>
      {/* The phone keeps the controls one row tall, as the shell's 390 reference does. */}
      <span className="hidden font-semibold text-[15px] text-(--text-strong) sm:inline">
        {(() => {
          const label = rangeLabel(
            days.length === 3 ? "week" : mode,
            days,
            i18n.language,
          );
          const year = days[0]?.getFullYear();
          if (!year) return label;
          if (days.length === 3 || mode === "week" || mode === "workweek")
            return i18n.language.startsWith("pt")
              ? `${label} de ${year}`
              : `${label} ${year}`;
          return label;
        })()}
      </span>
    </div>
  );
}

/**
 * The calendar: the next firing of each routine, the firings that already happened, and the
 * deadlines of tasks, in the four views the reference names. The page owns the range and the agent
 * filter; the grid owns only what fits in a day.
 */
export function CalendarView({
  anchor,
  draft,
  mode,
  onAnchorChange,
  onModeChange,
  onNew,
  onOpenRoutine,
  onPickSlot,
  onToggleAgent,
  hidden: controlledHidden,
  panelDate,
  selectedId,
}: {
  anchor: Date;
  /** A new routine being placed: the dashed card and its day/time (#708). */
  draft?: RoutineDraft | null;
  mode: CalendarMode;
  onAnchorChange: (date: Date) => void;
  onModeChange: (mode: CalendarMode) => void;
  onNew?: () => void;
  onOpenRoutine?: (item: CalendarItem) => void;
  onPickSlot?: (day: Date, minutes: number, agentId?: string) => void;
  /** The page bar's agent chip owns the filter when it passes these (#708 r2). */
  hidden?: ReadonlySet<string>;
  onToggleAgent?: (id: string) => void;
  /** The day the column is open for: the grid shows the three days around it. */
  panelDate?: Date | null;
  selectedId?: string | null;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [localHidden, setLocalHidden] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const controlled = controlledHidden !== undefined;
  const hidden = controlledHidden ?? localHidden;
  const [filterOpen, setFilterOpen] = useState(false);
  const timezone = browserTimezone();
  const range = useMemo(() => {
    if (mobile) {
      const days = rangeFor("week", panelDate ?? anchor).days;
      return {
        from: startOfDay(days[0]).toISOString(),
        to: endOfDay(days[days.length - 1]).toISOString(),
        days,
      };
    }
    if (panelDate) {
      const days = threeDayWindow(panelDate);
      return {
        from: startOfDay(days[0]).toISOString(),
        to: endOfDay(days[days.length - 1]).toISOString(),
        days,
      };
    }
    return rangeFor(mode, anchor);
  }, [anchor, mobile, mode, panelDate]);
  const calendar = useQuery(
    calendarQueryOptions(range.from, range.to, timezone),
  );
  const all = calendar.data?.items ?? [];
  const items = all.filter((item) => !item.agent || !hidden.has(item.agent.id));
  const agents = useMemo(() => {
    const map = new Map<string, CalendarAgent>();
    for (const item of all) if (item.agent) map.set(item.agent.id, item.agent);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [all]);

  const toggle = (id: string) => {
    if (onToggleAgent) {
      onToggleAgent(id);
      return;
    }
    setLocalHidden((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openDay = (day: Date) => {
    onAnchorChange(startOfDay(day));
    onModeChange("day");
  };
  /* The agent the filter leaves alone, when it leaves exactly one: the form starts on it. */
  const shownAgents = new Set(
    items.flatMap((item) => (item.agent ? [item.agent.id] : [])),
  );
  const onlyVisibleAgent =
    shownAgents.size === 1 ? [...shownAgents][0] : undefined;
  const slot =
    draft?.startDate && draft.time
      ? {
          date: new Date(`${draft.startDate}T12:00:00`),
          minutes:
            Number(draft.time.slice(0, 2)) * 60 +
            Number(draft.time.slice(3, 5)),
        }
      : null;

  const showAgenda = mode === "week" || mode === "workweek";
  const activeAgents = agents.filter((agent) => !hidden.has(agent.id)).length;
  const chip = (agent: CalendarAgent) => {
    const active = !hidden.has(agent.id);
    return (
      <button
        aria-pressed={active}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
          active
            ? "border-border bg-card text-foreground"
            : "border-border/60 border-dashed bg-transparent text-muted-foreground opacity-60",
        )}
        key={agent.id}
        onClick={() => toggle(agent.id)}
        type="button"
      >
        <AgentFace
          imageUrl={agent.avatarImageUrl}
          name={agent.name}
          seed={agent.avatarSeed}
          size={24}
        />
        <span className="max-w-32 truncate">{agent.name}</span>
      </button>
    );
  };

  if (mobile) {
    return (
      <MobileDayAgenda
        anchor={anchor}
        days={range.days}
        items={items}
        onNew={onNew}
        onOpenRoutine={onOpenRoutine}
        onSelectDay={onAnchorChange}
        onToday={() => onAnchorChange(startOfDay(new Date()))}
        sheetOpen={panelDate !== null && panelDate !== undefined}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {agents.length > 0 && !controlled ? (
        <>
          {/*
           * A phone gets a menu, not a row cut at the edge (#597). The same chips, wrapped in a
           * popover that fits the screen; the desktop keeps them in one line.
           */}
          <fieldset className="mt-3 hidden w-full min-w-0 shrink-0 gap-1.5 overflow-x-auto border-0 px-8 p-0 sm:flex">
            <legend className="sr-only">{t("Filter by agent")}</legend>
            {agents.map(chip)}
          </fieldset>
          <div className="mt-3 flex w-full min-w-0 shrink-0 px-4 sm:hidden">
            <Popover onOpenChange={setFilterOpen} open={filterOpen}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label={t("Filter by agent")}
                    className="h-8"
                    size="sm"
                    variant="outline"
                  />
                }
              >
                {t("Agents")} ({activeAgents}/{agents.length})
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)]"
              >
                <PopoverHeader>
                  <PopoverTitle>{t("Filter by agent")}</PopoverTitle>
                </PopoverHeader>
                <div className="flex flex-wrap gap-1.5">{agents.map(chip)}</div>
              </PopoverContent>
            </Popover>
          </div>
        </>
      ) : null}

      {calendar.data?.truncated ? (
        <p className="mt-2 px-8 text-muted-foreground text-xs" role="status">
          {t("There are more items in this range than fit on the screen.")}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col">
          {calendar.isPending ? (
            <div
              className="flex min-h-0 flex-1 flex-col gap-2 px-8 pb-8"
              data-testid="calendar-loading"
            >
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-full w-full" />
            </div>
          ) : calendar.isError ? (
            <div className="mt-8 flex flex-col items-start gap-3 px-8">
              <p className="text-destructive text-sm" role="alert">
                {calendar.error instanceof Error
                  ? calendar.error.message
                  : t("Couldn't load your calendar.")}
              </p>
              <Button
                onClick={() => calendar.refetch()}
                size="sm"
                variant="outline"
              >
                {t("Try again")}
              </Button>
            </div>
          ) : mobile && panelDate ? (
            <AgendaList
              days={range.days}
              items={items}
              onOpenRoutine={onOpenRoutine}
            />
          ) : panelDate || mode === "day" ? (
            <>
              {!panelDate && all.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-6 text-center">
                  <h2 className="font-semibold text-lg">
                    {t("Nothing scheduled yet")}
                  </h2>
                  <p className="max-w-sm text-muted-foreground text-sm">
                    {t(
                      "Set a routine and it appears here with the next time it runs.",
                    )}
                  </p>
                  {onNew ? (
                    <Button className="mt-1" onClick={onNew} size="sm">
                      <IconCalendarEvent />
                      {t("New routine")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <TimeGrid
                days={range.days}
                groupSameTime={range.days.length > 1}
                items={items}
                onOpenRoutine={onOpenRoutine}
                onPickSlot={
                  onPickSlot
                    ? (day, minutes) =>
                        onPickSlot(day, minutes, onlyVisibleAgent)
                    : undefined
                }
                selectedId={selectedId}
                slot={slot}
              />
            </>
          ) : mode === "month" ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-8">
              {!panelDate && all.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-6 text-center">
                  <h2 className="font-semibold text-lg">
                    {t("Nothing scheduled yet")}
                  </h2>
                  {onNew ? (
                    <Button className="mt-1" onClick={onNew} size="sm">
                      <IconCalendarEvent />
                      {t("New routine")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <MonthGrid
                days={range.days}
                items={items}
                onOpenDay={openDay}
                onOpenRoutine={onOpenRoutine}
              />
            </div>
          ) : (
            <>
              {!panelDate && all.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-6 text-center">
                  <h2 className="font-semibold text-lg">
                    {t("Nothing scheduled yet")}
                  </h2>
                  <p className="max-w-sm text-muted-foreground text-sm">
                    {t(
                      "Set a routine and it appears here with the next time it runs.",
                    )}
                  </p>
                  {onNew ? (
                    <Button className="mt-1" onClick={onNew} size="sm">
                      <IconCalendarEvent />
                      {t("New routine")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <div className="hidden min-h-0 flex-1 lg:flex">
                <TimeGrid
                  days={range.days}
                  groupSameTime
                  items={items}
                  onOpenRoutine={onOpenRoutine}
                  onPickSlot={
                    onPickSlot
                      ? (day, minutes) =>
                          onPickSlot(day, minutes, onlyVisibleAgent)
                      : undefined
                  }
                  selectedId={selectedId}
                />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto lg:hidden">
                <AgendaList
                  days={range.days}
                  items={items}
                  onOpenRoutine={onOpenRoutine}
                />
              </div>
            </>
          )}

          {showAgenda && items.length === 0 && !panelDate && all.length > 0 ? (
            <p className="mt-4 hidden shrink-0 items-center gap-2 text-muted-foreground text-sm lg:flex">
              <IconCalendarEvent className="size-4" />
              {t("Nothing scheduled.")}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
