import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * One standing instruction, as the Routines page sees it.
 *
 * `schedule` IS OPAQUE DISPLAY TEXT, NEVER A VALUE TO PARSE. The server computes it once, from the
 * same library that decides when the routine actually fires — prose for a shape it recognizes, the
 * raw five-field cron expression for anything stranger than that. Rendering it verbatim is the only
 * correct thing to do with it; a second cron-to-English implementation in the browser would drift
 * out of step with the server's the first time either one changes.
 */
export type RoutineRecord = {
  id: string;
  /** Which Bot carries it out, so a Bot's own dialog can show only its routines. */
  agentId: string;
  schedule: string;
  /** The expression behind `schedule`. Shown under the schedule control, never parsed here. */
  cron?: string;
  /**
   * What the schedule control can edit this routine as, read by the server; null for a shape the
   * control leaves to the Bot (every N weeks, a day of the month, a list of days).
   */
  cadence?: RoutineCadence | null;
  timezone: string;
  instruction: string;
  /** What the person called it, or null when they named it nothing: then its schedule heads the row. */
  title: string | null;
  /**
   * Where it posts. Name it by `title`, the conversation as the sidebar titles it: `name` is only its
   * Bots' names, so every conversation with General Assistant is called "General Assistant".
   */
  channel: {
    id: string;
    name: string | null;
    title: string | null;
    gone: boolean;
  };
  /**
   * True when this routine's creation made the target conversation and it is that routine's room
   * (#697). A stored fact from the server, never inferred from the channel's title.
   */
  dedicatedChannel: boolean;
  firesOnce?: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  createdAt?: string | null;
  /**
   * Null means no run has ever finished. An object with `status: null` means a run is open —
   * started but not yet finished, whether genuinely in flight or stuck there after repeated
   * dispatch failures. Neither is a failure; only `status: "failed"` is.
   */
  lastRun: {
    status: "succeeded" | "failed" | "skipped" | null;
    at: string | null;
    /** What the Bot did, or the short cause of a failure. Null on a server that predates it. */
    summary?: string | null;
  } | null;
  /** The last twelve firings, newest first: the strip on the row. `status: null` is one still open. */
  recentRuns?: RecentRun[];
};

export type RoutineCadence = {
  repeat: "hourly" | "daily" | "weekdays" | "weekly";
  /** `HH:MM`, 24-hour. For hourly only the minute counts. */
  time: string;
  /** Sunday is 0. Counts for weekly only. */
  weekday: number;
};

export type RecentRun = {
  status: "succeeded" | "failed" | "skipped" | "waiting" | null;
  startedAt: string;
  finishedAt: string | null;
  summary?: string | null;
};

export type SweepRecord = {
  lastSweptAt: string | null;
  working: boolean;
};

export type RoutinesPage = {
  routines: RoutineRecord[];
  sweep: SweepRecord;
};

export function nothingIsFiring(
  sweep: SweepRecord | undefined,
  routineCount: number,
): boolean {
  return sweep !== undefined && !sweep.working && routineCount > 0;
}

export const routineKeys = {
  all: ["routines"] as const,
  list: () => ["routines", "list"] as const,
  runs: (id: string) => ["routines", id, "runs"] as const,
};

/** One firing of a routine, scheduled or Run now. */
export type RoutineRunRecord = {
  id: string;
  status: "running" | "succeeded" | "failed" | "skipped" | "waiting";
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  /** A line on what the Bot did, or the short cause of a failure. Null when there is none. */
  summary?: string | null;
  /** What started it: the schedule, a person's Run now, or an event trigger. */
  source: "schedule" | "run_now" | "trigger";
  /**
   * The conversation this firing ran in (#327). Every run opens its own archived channel, so the
   * "Open conversation" beside a run has to name that one: the routine's own `channel` is where the
   * routine reports, not where its words and answer are.
   *
   * Optional because a server older than the field does not send it, mid-rollout; absent and null
   * both mean the run opened no conversation of its own and the destination is the best there is.
   */
  executionChannelId?: string | null;
};

export function routineRunsQueryOptions(id: string) {
  return queryOptions({
    queryKey: routineKeys.runs(id),
    queryFn: (): Promise<RoutineRunRecord[]> =>
      client(`/api/routines/${encodeURIComponent(id)}/runs`, "runs", {
        fallback: "This routine's runs could not be loaded.",
      }),
    // A run in flight settles within minutes; poll so Running turns into its outcome.
    refetchInterval: 5_000,
  });
}

/**
 * The signed-in person's own routines.
 *
 * Owner-scoped by the server on every read; there is no version of this that takes an owner id,
 * the same way `connectionsQueryOptions` answers only for whoever is asking.
 */
export function routinesQueryOptions() {
  return queryOptions({
    queryKey: routineKeys.list(),
    queryFn: async (): Promise<RoutinesPage> => {
      const response = await client("/api/routines", {
        fallback: "Your routines could not be loaded.",
      });
      const body = (await response.json()) as Partial<RoutinesPage>;
      return {
        // An older server has neither field: no strip and no control, never a crash.
        routines: (body.routines ?? []).map((routine) => ({
          ...routine,
          cron: routine.cron ?? "",
          cadence: routine.cadence ?? null,
          recentRuns: routine.recentRuns ?? [],
        })),
        sweep: body.sweep ?? { lastSweptAt: null, working: false },
      };
    },
  });
}
