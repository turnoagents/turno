import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  boardItems,
  botTasks,
  channels,
  routineRuns,
  routines,
} from "../db/schema";
import { describeCron } from "../routines/schedule";
import { expandRoutine } from "./expand";

/**
 * The Calendar API (#328).
 *
 * THREE KINDS OF THING ON ONE TIME AXIS: the future occurrences of a routine, the runs that already
 * happened, and the tasks with a due date. The first is expanded here, from the cron and its zone;
 * the second is read from `routine_runs`; the third is the board's `due_on`, which is a date without
 * a time and therefore travels as `date` + `allDay`.
 *
 * IT IS A PERSON'S CALENDAR. A routine is scoped by `owner_user_id`; a task is scoped by the board's
 * own visibility (own cards, plus shared company cards when company mode is on). A conversation
 * membership is not the gate for a routine: its owner is. No admin shortcut.
 */

type RouteContext = Context<{ Variables: AppVariables }>;

const MAX_WINDOW_DAYS = 93;
const MAX_ITEMS = 1_000;

class CalendarError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 404 | 503,
    message: string,
  ) {
    super(message);
    this.name = "CalendarError";
  }
}

export type CalendarAgent = {
  id: string;
  name: string;
  avatarSeed: string;
  avatarImageUrl: string | null;
};

export type CalendarRoutine = {
  id: string;
  title: string;
  schedule: string;
  cron: string;
  timezone: string;
  firesOnce: boolean;
  enabled: boolean;
  everyNWeeks: number | null;
  anchorAt: string | null;
  channelId: string;
  channelName: string | null;
  channelDeleted: boolean;
  nextRunAt: string | null;
};

export type CalendarLastRun = {
  status: string;
  finishedAt: string | null;
  summary: string | null;
};

export type CalendarRun = {
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  scheduledFor: string | null;
  summary: string | null;
  source: "schedule" | "run_now" | "trigger";
};

export type CalendarTask = {
  id: string | null;
  boardItemId: string;
  dueOn: string;
  status: string;
  channelId: string | null;
};

export type CalendarItem = {
  id: string;
  kind: "routine" | "run" | "task";
  title: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  date: string | null;
  agent: CalendarAgent | null;
  status: string;
  paused: boolean | null;
  estimatedMinutes: number | null;
  durationMinutes: number | null;
  href: string | null;
  routine: CalendarRoutine | null;
  run: CalendarRun | null;
  task: CalendarTask | null;
  lastRun: CalendarLastRun | null;
  summary: boolean;
  occurrenceCount: number | null;
  recurrence: { everyMinutes: number } | null;
};

type RoutineRow = {
  id: string;
  agentId: string;
  title: string | null;
  instruction: string;
  cron: string;
  timezone: string;
  everyNWeeks: number | null;
  anchorAt: Date | null;
  firesOnce: boolean;
  enabled: boolean;
  channelId: string;
  channelName: string | null;
  channelDeleted: boolean;
  nextRunAt: Date | null;
  agentName: string | null;
  avatarSeed: string | null;
  avatarUpdatedAt: Date | null;
};

type RunRow = {
  id: string;
  routineId: string;
  status: "succeeded" | "failed" | "skipped" | "waiting" | null;
  source?: "schedule" | "schedule_late" | "run_now" | "trigger" | null;
  startedAt: Date;
  finishedAt: Date | null;
  scheduledFor: Date | null;
  summary: string | null;
};

type TaskRow = {
  id: string;
  title: string;
  dueOn: string;
  status: string;
  taskId: string | null;
  assigneeKind: string | null;
  assigneeId: string | null;
  assigneeAgentId: string | null;
  createdByKind: string;
  createdById: string;
  taskAgentId: string | null;
  taskChannelId: string | null;
  taskResolvedAt: Date | null;
};

function fail(c: RouteContext, error: CalendarError) {
  return c.json(
    { error: { code: error.code, message: error.message } },
    error.status,
  );
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function agentOf(row: {
  agentId: string;
  agentName: string | null;
  avatarSeed: string | null;
  avatarUpdatedAt: Date | null;
}): CalendarAgent {
  return {
    id: row.agentId,
    name: row.agentName ?? "",
    avatarSeed: row.avatarSeed ?? row.agentId,
    avatarImageUrl:
      row.avatarUpdatedAt instanceof Date
        ? `/api/agents/${encodeURIComponent(row.agentId)}/avatar?v=${row.avatarUpdatedAt.getTime()}`
        : null,
  };
}

function titleOf(row: { title: string | null; instruction: string }): string {
  const title = row.title?.trim();
  return title && title.length > 0
    ? title
    : row.instruction.trim().replace(/\s+/g, " ").slice(0, 200);
}

function routineOf(row: RoutineRow): CalendarRoutine {
  let schedule = row.cron;
  try {
    schedule = describeCron(row.cron) || row.cron;
  } catch {
    // A stored expression this build cannot describe is still a real schedule; show it raw.
  }
  return {
    id: row.id,
    title: titleOf(row),
    schedule: row.firesOnce ? "Once" : schedule,
    cron: row.cron,
    timezone: row.timezone,
    firesOnce: row.firesOnce,
    enabled: row.enabled,
    everyNWeeks: row.everyNWeeks,
    anchorAt: row.anchorAt ? iso(row.anchorAt) : null,
    channelId: row.channelId,
    channelName: row.channelName,
    channelDeleted: row.channelDeleted,
    nextRunAt: row.nextRunAt ? iso(row.nextRunAt) : null,
  };
}

function latestOf(
  map: Map<string, RunRow>,
  routineId: string,
): CalendarLastRun | null {
  const run = map.get(routineId);
  if (!run) return null;
  return {
    status: run.status ?? "running",
    finishedAt: run.finishedAt ? iso(run.finishedAt) : null,
    summary: run.summary,
  };
}

function localDate(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function parseTimeZone(raw: string | undefined): string {
  const timezone = raw?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
  } catch {
    throw new CalendarError(
      "calendar.invalid_timezone",
      400,
      "That is not a timezone I know.",
    );
  }
  return timezone;
}

function parseDate(raw: string | undefined, name: "from" | "to"): Date {
  if (!raw) {
    throw new CalendarError(
      "calendar.invalid_window",
      400,
      `${name} is required.`,
    );
  }
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) {
    throw new CalendarError(
      "calendar.invalid_window",
      400,
      `${name} must be an ISO date.`,
    );
  }
  return value;
}

export function createCalendarRoutes(deps: {
  database: Database;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  company?: () => Promise<boolean>;
  now?: () => Date;
}): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", deps.requireUser);

  const route =
    (handler: (c: RouteContext) => Promise<Response>) =>
    async (c: RouteContext) => {
      try {
        return await handler(c);
      } catch (error) {
        if (error instanceof CalendarError) return fail(c, error);
        // The log names the error type only; a routine instruction is somebody's data.
        console.error(
          JSON.stringify({
            type: "calendar-route-failed",
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
        return c.json(
          {
            error: {
              code: "calendar.internal",
              message: "That did not work.",
            },
          },
          503,
        );
      }
    };

  app.get(
    "/",
    route(async (c) => {
      const from = parseDate(c.req.query("from"), "from");
      const to = parseDate(c.req.query("to"), "to");
      if (from.getTime() > to.getTime()) {
        throw new CalendarError(
          "calendar.invalid_window",
          400,
          "The window starts after it ends.",
        );
      }
      if (to.getTime() - from.getTime() > MAX_WINDOW_DAYS * 86_400_000) {
        throw new CalendarError(
          "calendar.window_too_large",
          400,
          `The calendar reads at most ${MAX_WINDOW_DAYS} days at a time.`,
        );
      }
      const timezone = parseTimeZone(c.req.query("timezone"));
      const agentId = c.req.query("agentId")?.trim() || undefined;
      const actorId = c.var.actor.id;
      const now = deps.now?.() ?? new Date();
      let company = false;
      if (deps.company) {
        try {
          company = await deps.company();
        } catch {
          // A board that cannot say whether company mode is on is read as the person's own board.
          company = false;
        }
      }

      const routineRows = (await deps.database
        .select({
          id: routines.id,
          agentId: routines.agentId,
          title: routines.title,
          instruction: routines.instruction,
          cron: routines.cron,
          timezone: routines.timezone,
          everyNWeeks: routines.everyNWeeks,
          anchorAt: routines.anchorAt,
          firesOnce: routines.firesOnce,
          enabled: routines.enabled,
          channelId: routines.channelId,
          nextRunAt: routines.nextRunAt,
          channelName: sql<
            string | null
          >`coalesce(${channels.title}, ${channels.summary}, ${channels.name})`,
          channelDeleted: sql<boolean>`${channels.id} is null or ${channels.deletedAt} is not null`,
          agentName: agents.name,
          avatarSeed: agentProfiles.avatarSeed,
          avatarUpdatedAt: agentProfiles.avatarUpdatedAt,
        })
        .from(routines)
        .innerJoin(agents, eq(agents.id, routines.agentId))
        .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .leftJoin(channels, eq(channels.id, routines.channelId))
        .where(
          and(
            eq(routines.ownerUserId, actorId),
            ...(agentId ? [eq(routines.agentId, agentId)] : []),
          ),
        )) as unknown as RoutineRow[];

      const routineMap = new Map(
        routineRows.map((row) => [row.id, row] as const),
      );
      const routineAgentIds = new Set(routineRows.map((row) => row.agentId));
      const routineIds = [...routineMap.keys()];

      const runRows = (routineIds.length === 0
        ? []
        : await deps.database
            .select({
              id: routineRuns.id,
              routineId: routineRuns.routineId,
              status: routineRuns.status,
              startedAt: routineRuns.startedAt,
              finishedAt: routineRuns.finishedAt,
              scheduledFor: routineRuns.scheduledFor,
              summary: routineRuns.summary,
              source: routineRuns.source,
            })
            .from(routineRuns)
            .where(
              and(
                inArray(routineRuns.routineId, routineIds),
                gte(routineRuns.startedAt, from),
                lte(routineRuns.startedAt, to),
              ),
            )
            .orderBy(asc(routineRuns.startedAt), asc(routineRuns.id))
            .limit(MAX_ITEMS + 1)) as unknown as RunRow[];

      const latestRows = (routineIds.length === 0
        ? []
        : await deps.database
            .selectDistinctOn([routineRuns.routineId], {
              id: routineRuns.id,
              routineId: routineRuns.routineId,
              status: routineRuns.status,
              startedAt: routineRuns.startedAt,
              finishedAt: routineRuns.finishedAt,
              scheduledFor: routineRuns.scheduledFor,
              summary: routineRuns.summary,
              source: routineRuns.source,
            })
            .from(routineRuns)
            .where(inArray(routineRuns.routineId, routineIds))
            .orderBy(
              routineRuns.routineId,
              desc(routineRuns.startedAt),
              desc(routineRuns.id),
            )) as unknown as RunRow[];
      const latestMap = new Map(
        latestRows.map((run) => [run.routineId, run] as const),
      );

      const durationRows = (routineIds.length === 0
        ? []
        : await deps.database
            .select({
              routineId: routineRuns.routineId,
              minutes: sql<number>`round(avg(extract(epoch from (${routineRuns.finishedAt} - ${routineRuns.startedAt})) / 60))::int`,
            })
            .from(routineRuns)
            .where(
              and(
                inArray(routineRuns.routineId, routineIds),
                eq(routineRuns.status, "succeeded"),
                isNotNull(routineRuns.finishedAt),
                gte(
                  routineRuns.finishedAt,
                  new Date(now.getTime() - 90 * 86_400_000),
                ),
              ),
            )
            .groupBy(routineRuns.routineId)) as unknown as Array<{
        routineId: string;
        minutes: number | null;
      }>;
      const estimatedMap = new Map(
        durationRows
          .filter((row) => row.minutes !== null && row.minutes > 0)
          .map((row) => [row.routineId, row.minutes as number] as const),
      );

      const items: CalendarItem[] = [];

      if (to.getTime() > now.getTime()) {
        const after = new Date(Math.max(from.getTime(), now.getTime()));
        for (const row of routineRows) {
          const expanded = expandRoutine(row, after, to);
          if (expanded.occurrences.length === 0) continue;
          const routine = routineOf(row);
          const agent = agentOf(row);
          const estimated = estimatedMap.get(row.id) ?? null;
          const lastRun = latestOf(latestMap, row.id);
          if (expanded.summary) {
            const start = expanded.occurrences[0];
            if (!start) continue;
            items.push({
              id: `routine:${row.id}:summary`,
              kind: "routine",
              title: routine.title,
              start: iso(start),
              end: null,
              allDay: false,
              date: null,
              agent,
              status: "scheduled",
              paused: !row.enabled,
              estimatedMinutes: estimated,
              durationMinutes: null,
              href: null,
              routine,
              run: null,
              task: null,
              lastRun,
              summary: true,
              occurrenceCount: expanded.occurrenceCount,
              recurrence: expanded.everyMinutes
                ? { everyMinutes: expanded.everyMinutes }
                : null,
            });
            continue;
          }
          for (const occurrence of expanded.occurrences) {
            const end =
              estimated !== null
                ? new Date(occurrence.getTime() + estimated * 60_000)
                : null;
            items.push({
              id: `routine:${row.id}:${iso(occurrence)}`,
              kind: "routine",
              title: routine.title,
              start: iso(occurrence),
              end: end ? iso(end) : null,
              allDay: false,
              date: null,
              agent,
              status: "scheduled",
              paused: !row.enabled,
              estimatedMinutes: estimated,
              durationMinutes: null,
              href: null,
              routine,
              run: null,
              task: null,
              lastRun,
              summary: false,
              occurrenceCount: 1,
              recurrence: null,
            });
          }
        }
      }

      for (const run of runRows) {
        const row = routineMap.get(run.routineId);
        if (!row) continue;
        const start = run.scheduledFor ?? run.startedAt;
        const duration =
          run.finishedAt === null
            ? null
            : Math.max(
                0,
                Math.round(
                  (run.finishedAt.getTime() - run.startedAt.getTime()) / 60_000,
                ),
              );
        items.push({
          id: `run:${run.id}`,
          kind: "run",
          title: titleOf(row),
          start: iso(start),
          end: run.finishedAt ? iso(run.finishedAt) : null,
          allDay: false,
          date: null,
          agent: agentOf(row),
          status: run.status ?? "running",
          paused: !row.enabled,
          estimatedMinutes: estimatedMap.get(row.id) ?? null,
          durationMinutes: duration,
          href: `/channel/${encodeURIComponent(row.channelId)}?run=${encodeURIComponent(run.id)}`,
          routine: routineOf(row),
          run: {
            id: run.id,
            status: run.status ?? "running",
            startedAt: iso(run.startedAt),
            finishedAt: run.finishedAt ? iso(run.finishedAt) : null,
            scheduledFor: run.scheduledFor ? iso(run.scheduledFor) : null,
            summary: run.summary,
            source:
              run.source === "trigger"
                ? "trigger"
                : run.source === "run_now"
                  ? "run_now"
                  : "schedule",
          },
          task: null,
          lastRun: latestOf(latestMap, row.id),
          summary: false,
          occurrenceCount: 1,
          recurrence: null,
        });
      }

      const fromDate = localDate(from, timezone);
      const toDate = localDate(to, timezone);
      const reach = company
        ? or(eq(boardItems.shared, true), eq(boardItems.ownerUserId, actorId))
        : eq(boardItems.ownerUserId, actorId);
      const taskRows = (await deps.database
        .select({
          id: boardItems.id,
          title: boardItems.title,
          dueOn: boardItems.dueOn,
          status: boardItems.status,
          taskId: boardItems.taskId,
          assigneeKind: boardItems.assigneeKind,
          assigneeId: boardItems.assigneeId,
          assigneeAgentId: boardItems.assigneeAgentId,
          createdByKind: boardItems.createdByKind,
          createdById: boardItems.createdById,
          taskAgentId: botTasks.agentId,
          taskChannelId: botTasks.channelId,
          taskResolvedAt: botTasks.resolvedAt,
        })
        .from(boardItems)
        .leftJoin(botTasks, eq(botTasks.id, boardItems.taskId))
        .where(
          and(
            isNull(boardItems.archivedAt),
            isNotNull(boardItems.dueOn),
            gte(boardItems.dueOn, fromDate),
            lte(boardItems.dueOn, toDate),
            ...(reach ? [reach] : []),
          ),
        )
        .orderBy(asc(boardItems.dueOn), asc(boardItems.id))
        .limit(MAX_ITEMS + 1)) as unknown as TaskRow[];

      const resolvedTaskAgents = taskRows.map((row) => {
        const assigned = row.assigneeKind === "agent" ? row.assigneeId : null;
        return (
          row.taskAgentId ??
          assigned ??
          (row.assigneeKind === "person" ? null : row.assigneeAgentId) ??
          (row.createdByKind === "agent" ? row.createdById : null)
        );
      });
      const missingAgentIds = [
        ...new Set(
          resolvedTaskAgents.filter(
            (id): id is string =>
              typeof id === "string" && !routineAgentIds.has(id),
          ),
        ),
      ];
      const taskAgentRows = (missingAgentIds.length === 0
        ? []
        : await deps.database
            .select({
              agentId: agents.id,
              agentName: agents.name,
              avatarSeed: agentProfiles.avatarSeed,
              avatarUpdatedAt: agentProfiles.avatarUpdatedAt,
            })
            .from(agents)
            .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
            .where(inArray(agents.id, missingAgentIds))) as unknown as Array<{
        agentId: string;
        agentName: string | null;
        avatarSeed: string | null;
        avatarUpdatedAt: Date | null;
      }>;
      const taskAgentMap = new Map(
        taskAgentRows.map((row) => [row.agentId, row] as const),
      );

      taskRows.forEach((row, index) => {
        const resolvedAgentId = resolvedTaskAgents[index] ?? null;
        // A task with no agent is a person's own card, not work the Calendar can draw for an agent.
        if (!resolvedAgentId) return;
        if (agentId && resolvedAgentId !== agentId) return;
        const routineAgent = routineRows.find(
          (candidate) => candidate.agentId === resolvedAgentId,
        );
        const agentRow =
          routineAgent ?? taskAgentMap.get(resolvedAgentId) ?? null;
        if (!agentRow) return;
        const status = row.taskResolvedAt !== null ? "done" : row.status;
        const agent = agentOf({
          agentId: agentRow.agentId,
          agentName: agentRow.agentName,
          avatarSeed: agentRow.avatarSeed,
          avatarUpdatedAt: agentRow.avatarUpdatedAt,
        });
        items.push({
          id: `task:${row.id}`,
          kind: "task",
          title: row.title,
          start: null,
          end: null,
          allDay: true,
          date: row.dueOn,
          agent,
          status,
          paused: null,
          estimatedMinutes: null,
          durationMinutes: null,
          href: row.taskChannelId
            ? `/channel/${encodeURIComponent(row.taskChannelId)}`
            : `/tasks/board?card=${encodeURIComponent(row.id)}`,
          routine: null,
          run: null,
          task: {
            id: row.taskId,
            boardItemId: row.id,
            dueOn: row.dueOn,
            status,
            channelId: row.taskChannelId,
          },
          lastRun: null,
          summary: false,
          occurrenceCount: 1,
          recurrence: null,
        });
      });

      items.sort((left, right) => {
        const leftAt = left.start ?? `${left.date ?? ""}T00:00:00.000Z`;
        const rightAt = right.start ?? `${right.date ?? ""}T00:00:00.000Z`;
        return leftAt.localeCompare(rightAt) || left.id.localeCompare(right.id);
      });
      const truncated = items.length > MAX_ITEMS;
      const page = truncated ? items.slice(0, MAX_ITEMS) : items;
      return c.json({
        items: page,
        truncated,
        window: {
          from: iso(from),
          to: iso(to),
          timezone,
        },
      });
    }),
  );

  return app;
}
