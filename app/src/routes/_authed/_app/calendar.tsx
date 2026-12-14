import { IconChevronDown, IconPlus, IconRobot } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  CALENDAR_MODES,
  CalendarToolbar,
  CalendarView,
  initialMode,
  modeForWidth,
  useNarrowCalendar,
} from "@/components/calendar/calendar-page";
import { CalendarPanel } from "@/components/calendar/calendar-panel";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterChip } from "@/components/ui/filter-chip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useIsMobile } from "@/hooks/use-mobile";
import { addDays, dayKey, rangeFor, startOfDay } from "@/lib/calendar/date";
import { browserTimezone, calendarQueryOptions } from "@/lib/calendar/queries";
import { nextWeeklyDate, threeDayWindow } from "@/lib/calendar/three-day";
import type { CalendarAgent, CalendarMode } from "@/lib/calendar/types";
import { icons } from "@/lib/icons";
import type { RoutineDraft } from "@/lib/routines/form";
import { searchTextEntry } from "@/lib/search-text";

export type CalendarSearch = {
  new?: true;
  routine?: string;
  /** The clicked day of a new routine or event, `YYYY-MM-DD`. */
  start?: string;
  /** The clicked time of a new routine, `HH:MM`. */
  time?: string;
  /** The agent the filter had on when the slot was clicked. */
  agentId?: string;
};

/** The calendar: routines expanded into their next firings, past runs and task deadlines. */
export const Route = createFileRoute("/_authed/_app/calendar")({
  validateSearch: (search: Record<string, unknown>): CalendarSearch => ({
    ...(search.new === true || search.new === "true" ? { new: true } : {}),
    ...searchTextEntry("routine", search.routine),
    ...searchTextEntry("start", search.start),
    ...searchTextEntry("time", search.time),
    ...searchTextEntry("agentId", search.agentId),
  }),
  component: CalendarPage,
});

function dateFromKey(key: string | undefined): Date | null {
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

function CalendarPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [mode, setMode] = useState<CalendarMode>(initialMode);
  const [anchor, setAnchor] = useState<Date>(() => startOfDay(new Date()));
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const isMobile = useIsMobile();
  const narrow = useNarrowCalendar();
  /*
   * The window can shrink after the page opened, when the mode was read at mount (#597). A phone
   * leaves Week and Work week before they are squeezed; Week stays available as the agenda list.
   */
  useEffect(() => {
    const next = modeForWidth(mode, narrow);
    if (next !== mode) setMode(next);
  }, [narrow, mode]);
  const modes = CALENDAR_MODES.filter(
    (entry) => !isMobile || entry.id !== "workweek",
  );

  const panelOpen = search.new === true || search.routine !== undefined;
  const panelDate =
    dateFromKey(search.start) ?? (panelOpen ? startOfDay(anchor) : null);
  /* The same window the grid reads, so the agent list is the one on screen. */
  const range = useMemo(() => {
    if (panelDate) {
      const days = isMobile
        ? rangeFor("week", panelDate).days
        : threeDayWindow(panelDate);
      return {
        from: startOfDay(days[0]).toISOString(),
        to: new Date(
          days[days.length - 1]?.getFullYear() ?? 1970,
          days[days.length - 1]?.getMonth() ?? 0,
          (days[days.length - 1]?.getDate() ?? 1) + 1,
        ).toISOString(),
        days,
      };
    }
    return rangeFor(mode, anchor);
  }, [anchor, isMobile, mode, panelDate]);
  const calendar = useQuery(
    calendarQueryOptions(range.from, range.to, browserTimezone()),
  );
  const agents = useMemo(() => {
    const map = new Map<string, CalendarAgent>();
    for (const item of calendar.data?.items ?? [])
      if (item.agent) map.set(item.agent.id, item.agent);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [calendar.data]);

  const draft: RoutineDraft | null =
    search.new === true && panelDate
      ? {
          repeat: "weekly",
          weekday: String(panelDate.getDay()),
          time: search.time ?? "09:00",
          startDate: dayKey(panelDate),
          agentId: search.agentId,
        }
      : null;

  const openNew = (day: Date = anchor, minutes?: number, agentId?: string) => {
    const time =
      minutes === undefined
        ? undefined
        : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    /*
     * A weekly routine has no start date on the server: the first run is the coming weekday at that
     * time (#708 r2). A slot clicked two weeks ahead therefore lands on the next one, and the form
     * says the same date the grid shows.
     */
    const first =
      time !== undefined ? nextWeeklyDate(day.getDay(), time) : startOfDay(day);
    void navigate({
      to: "/calendar",
      search: {
        new: true,
        start: dayKey(first),
        ...(time ? { time } : {}),
        ...(agentId ? { agentId } : {}),
      },
    });
  };
  const closePanel = () => void navigate({ to: "/calendar", search: {} });
  const toggleAgent = (id: string) =>
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /* The arrows move one day while the column is open, and a period otherwise. */
  const shift = (direction: -1 | 1) => {
    if (panelOpen && panelDate) {
      void navigate({
        to: "/calendar",
        search: {
          ...search,
          start: dayKey(addDays(panelDate, direction)),
        },
      });
      return;
    }
    setAnchor((current) =>
      mode === "month"
        ? current
        : addDays(current, (mode === "day" ? 1 : 7) * direction),
    );
  };

  const agentChip = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <FilterChip
            aria-label={t("Filter by agent")}
            className="h-8 shrink-0"
            type="button"
          >
            <IconRobot aria-hidden="true" className="size-3.5" />
            {t("Agent")}
            <IconChevronDown aria-hidden="true" className="size-3.5" />
          </FilterChip>
        }
      />
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuLabel>{t("Filter by agent")}</DropdownMenuLabel>
        {agents.map((agent) => (
          <DropdownMenuCheckboxItem
            checked={!hidden.has(agent.id)}
            key={agent.id}
            onCheckedChange={() => toggleAgent(agent.id)}
          >
            <AgentFace
              imageUrl={agent.avatarImageUrl}
              name={agent.name}
              seed={agent.avatarSeed}
              size={20}
            />
            <span className="min-w-0 truncate">{agent.name}</span>
          </DropdownMenuCheckboxItem>
        ))}
        {hidden.size > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setHidden(new Set())}>
              {t("Show everyone")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <CalendarPanel
      draft={draft}
      onClose={closePanel}
      onCreated={closePanel}
      open={panelOpen}
      routineId={search.routine ?? null}
    >
      <PageShell
        action={
          isMobile || panelOpen ? null : (
            <Button className="h-8" onClick={() => openNew()} size="sm">
              <IconPlus />
              {t("New routine")}
            </Button>
          )
        }
        description={t(
          "When each agent runs next, what already ran, and the deadlines of your tasks — in one calendar.",
        )}
        flush
        title={t("Calendar")}
        titleIcon={icons.workspace.calendar}
        toolbar={
          isMobile ? undefined : (
            <CalendarToolbar
              anchor={anchor}
              days={
                panelOpen && panelDate ? threeDayWindow(panelDate) : undefined
              }
              mode={mode}
              onAnchorChange={setAnchor}
              onShift={panelOpen ? shift : undefined}
            />
          )
        }
        view={
          isMobile ? undefined : (
            <>
              <SegmentedControl
                aria-label={t("View")}
                className="shrink-0"
                onValueChange={(value) => setMode(value as CalendarMode)}
                options={modes.map((entry) => ({
                  id: entry.id,
                  label: t(entry.label),
                }))}
                value={mode}
              />
              {agents.length > 0 ? agentChip : null}
            </>
          )
        }
        width="board"
      >
        <CalendarView
          anchor={anchor}
          draft={draft}
          hidden={hidden}
          mode={mode}
          onAnchorChange={setAnchor}
          onModeChange={setMode}
          onNew={() => openNew()}
          onOpenRoutine={(item) =>
            item.routine &&
            void navigate({
              to: "/calendar",
              search: {
                routine: item.routine.id,
                start: item.start
                  ? dayKey(new Date(item.start))
                  : (item.date ?? dayKey(anchor)),
              },
            })
          }
          onPickSlot={(day, minutes, agentId) => openNew(day, minutes, agentId)}
          onToggleAgent={toggleAgent}
          panelDate={panelDate}
          selectedId={search.routine}
        />
      </PageShell>
    </CalendarPanel>
  );
}
