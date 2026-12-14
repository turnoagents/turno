import { describeCron } from "@openbot/shared/cron-words";
import {
  IconChevronDown,
  IconCircleCheck,
  IconCircleX,
  IconClockPause,
  IconLoader2,
  IconPlayerPlay,
  IconPlayerSkipForward,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { ProviderIcon } from "@/components/brand/provider-icons";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { agentPluginsQueryOptions } from "@/lib/plugins/queries";
import {
  routineConnectPrompt,
  routineFailureSummary,
} from "@/lib/routines/failure-text";
import {
  HOURS,
  minuteOptions,
  scheduleText,
  suggestedRoutineName,
  WEEKDAY_LABEL,
} from "@/lib/routines/form";
import { isOneShotDone, routineScheduleLine } from "@/lib/routines/list";
import { setRoutineScheduleMutationOptions } from "@/lib/routines/mutations";
import type {
  RoutineCadence,
  RoutineRecord,
  RoutineRunRecord,
} from "@/lib/routines/queries";
import { routineReasonKey } from "@/lib/routines/reason-words";
import {
  appMarksOf,
  cronOfCadence,
  durationText,
  modelName,
  modelProviderMark,
  stripBars,
  timeParts,
  untilText,
  whenText,
} from "@/lib/routines/row";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { useRoutineRuns } from "./use-routine-runs";

/**
 * The model a Bot runs on, when its owner picked one. The list of Bots does not carry it (only a
 * Bot's own read does), so the row asks for it; a Bot nobody picked a model for shows none.
 */
function useBotModel(agentId: string, bot: AgentProfile | undefined) {
  const detail = useQuery(agentQueryOptions(agentId));
  return detail.data?.model ?? bot?.model ?? null;
}

/**
 * A routine's schedule as the row says it (#606). The server's `schedule` is prose when it knows the
 * shape and the raw cron when it doesn't; `describeCron` (the server's own formatter) gives the
 * known shape here too, so an old server that sent a raw expression still reads in words.
 */
function scheduleWords(routine: RoutineRecord): string {
  const source = routine.cron || routine.schedule;
  const described = describeCron(source);
  // `describeCron` leaves a schedule it does not recognise exactly as it came in; in that case the
  // server's own sentence is the one to show.
  const text = described === source ? routine.schedule : described;
  return scheduleText(text);
}

const BAR = {
  ok: "bg-emerald-500/60",
  failed: "bg-destructive",
  skipped: "bg-amber-500",
  running: "animate-pulse bg-muted-foreground/70",
  empty: "bg-muted-foreground/20",
} as const;

/** The last twelve firings as thin bars: green for ran, red for failed, grey for none yet. */
function RunStrip({
  routine,
  recentRuns,
}: {
  routine: RoutineRecord;
  /** The run read's own list, when it is fresher than the list page's copy (#559). */
  recentRuns?: RoutineRecord["recentRuns"];
}) {
  const { t } = useTranslation();
  const bars = stripBars(recentRuns ?? routine.recentRuns ?? []);
  const label = t("Last {{count}} runs", { count: bars.length });
  return (
    <span
      aria-label={label}
      className="flex h-4 items-center gap-[3px]"
      data-testid="run-strip"
      role="img"
    >
      {bars.map((bar, index) => (
        <span
          className={cn("h-3.5 w-[3px] rounded-full", BAR[bar.kind])}
          data-kind={bar.kind}
          // biome-ignore lint/suspicious/noArrayIndexKey: twelve fixed places, oldest first
          key={index}
          title={bar.startedAt ? whenText(bar.startedAt) : undefined}
        />
      ))}
    </span>
  );
}

/** "Last run yesterday 09:00" with the state's own icon; the failed one says so in words and red. */
function LastRunLabel({
  routine,
  last: effective,
}: {
  routine: RoutineRecord;
  /** The run read's own latest, when it is fresher than the list page's copy (#559). */
  last?: RoutineRecord["lastRun"];
}) {
  const { t } = useTranslation();
  const last = effective ?? routine.lastRun;
  let icon = <IconClockPause className="size-3.5" />;
  let text = t("Hasn't run yet");
  let tone = "text-muted-foreground";
  if (last && last.status === null) {
    icon = <IconLoader2 className="size-3.5 animate-spin" />;
    text = t("Running…");
  } else if (last) {
    const when = last.at ? whenText(last.at) : t("recently");
    if (last.status === "failed") {
      icon = <IconCircleX className="size-3.5" />;
      text = t("Failed {{when}}", { when });
      tone = "text-destructive";
    } else if (last.status === "skipped") {
      icon = <IconPlayerSkipForward className="size-3.5" />;
      text = t("Skipped {{when}}", { when });
      tone = "text-amber-600 dark:text-amber-500";
    } else {
      icon = <IconCircleCheck className="size-3.5 text-emerald-500" />;
      text = t("Last run {{when}}", { when });
    }
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", tone)}>
      {icon}
      {text}
    </span>
  );
}

/** What the Bot reaches (its apps) → where it posts | the model it runs on. */
function Flow({
  routine,
  bot,
  showBot,
}: {
  routine: RoutineRecord;
  bot: AgentProfile | undefined;
  showBot: boolean;
}) {
  const { t } = useTranslation();
  const plugins = useQuery(agentPluginsQueryOptions(routine.agentId));
  const apps = appMarksOf((plugins.data?.tools ?? []).map((tool) => tool.ref));
  const model = useBotModel(routine.agentId, bot);
  const provider = modelProviderMark(model?.provider);
  const conversation =
    routine.dedicatedChannel === true
      ? t("A new conversation each time")
      : (routine.channel.title ?? t("Untitled conversation"));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-muted-foreground text-xs">
      {showBot ? (
        <Link
          className="inline-flex min-w-0 items-center gap-2 rounded-md font-medium text-foreground text-sm hover:underline"
          params={{ agentId: routine.agentId }}
          to="/bots/$agentId/routines"
        >
          {bot ? (
            // The Bot's own picture, where one was added (#376, D03): the dialog promises it
            // shows in the list, the conversations and Explore, and this row drew the generated
            // face only.
            <AgentFace
              imageUrl={bot.avatarImageUrl}
              name={bot.name}
              seed={bot.avatarSeed}
              size={28}
            />
          ) : null}
          <span className="truncate">{bot?.name ?? t("An agent")}</span>
        </Link>
      ) : null}
      {apps.length > 0 ? (
        <span className="inline-flex items-center gap-1.5">
          {apps.map((app) => (
            <BrandMark
              className="size-4"
              id={app.id}
              key={app.id}
              name={app.name}
            />
          ))}
        </span>
      ) : null}
      {/*
       * #327 removes one block: the destination of a routine (the conversation). It is this span
       * and nothing else — the apps, the agent and the model stay. No field is added for it.
       */}
      <span className="inline-flex min-w-0 items-center gap-2">
        {showBot || apps.length > 0 ? <span aria-hidden="true">→</span> : null}
        {routine.channel.gone ? (
          <span className="text-destructive">{t("Conversation deleted")}</span>
        ) : (
          <Link
            className="inline-flex max-w-56 items-center gap-1.5 hover:text-foreground hover:underline"
            params={{ channelId: routine.channel.id }}
            to="/channel/$channelId"
          >
            <span className="truncate" title={conversation}>
              {conversation}
            </span>
          </Link>
        )}
      </span>
      {provider ? (
        <>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          <span
            className="inline-flex items-center gap-1.5"
            title={model ? modelName(model.model) : undefined}
          >
            <ProviderIcon provider={provider} size={14} />
            <span className="sr-only">
              {model ? modelName(model.model) : null}
            </span>
          </span>
        </>
      ) : null}
    </div>
  );
}

const REPEAT_ORDER = ["hourly", "daily", "weekdays", "weekly"] as const;
const REPEAT_LABEL = {
  hourly: "Hourly",
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
} as const;

/**
 * Hourly, daily, weekdays or weekly, and the time. It saves as it changes, the way the switch does;
 * the server's sentence for a refused schedule shows under it. A schedule the control cannot read
 * (every N weeks, a day of the month) shows its expression and sends the person to the Bot.
 */
export function ScheduleEditor({ routine }: { routine: RoutineRecord }) {
  const { t } = useTranslation();
  const save = useMutation(setRoutineScheduleMutationOptions(queryClient));
  const cadence = routine.cadence ?? null;
  const change = (next: RoutineCadence) =>
    save.mutate({ id: routine.id, cron: cronOfCadence(next) });
  const parts = cadence ? timeParts(cadence.time) : null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium text-sm">{t("Schedule")}</h3>
      {cadence && parts ? (
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            onValueChange={(value) =>
              change({ ...cadence, repeat: value as RoutineCadence["repeat"] })
            }
            value={cadence.repeat}
          >
            <TabsList aria-label={t("How often")}>
              {REPEAT_ORDER.map((repeat) => (
                <TabsTrigger key={repeat} value={repeat}>
                  {t(REPEAT_LABEL[repeat])}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {cadence.repeat === "weekly" ? (
            <Select
              items={Object.fromEntries(
                WEEKDAY_LABEL.map((label, index) => [String(index), t(label)]),
              )}
              onValueChange={(value) =>
                change({ ...cadence, weekday: Number(value) })
              }
              value={String(cadence.weekday)}
            >
              <SelectTrigger aria-label={t("Day of the week")} className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {WEEKDAY_LABEL.map((label, index) => (
                    <SelectItem key={label} value={String(index)}>
                      {t(label)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : null}
          <span className="inline-flex items-center gap-1.5">
            {cadence.repeat === "hourly" ? (
              <span className="text-muted-foreground text-sm">
                {t("at minute")}
              </span>
            ) : (
              <Select
                items={Object.fromEntries(HOURS.map((hour) => [hour, hour]))}
                onValueChange={(hour) =>
                  change({
                    ...cadence,
                    time: `${hour}:${parts.minute}`,
                  })
                }
                value={parts.hour}
              >
                <SelectTrigger aria-label={t("Hour")} className="w-[4.5rem]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {HOURS.map((hour) => (
                      <SelectItem key={hour} value={hour}>
                        {hour}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
            {cadence.repeat === "hourly" ? null : (
              <span aria-hidden="true">:</span>
            )}
            <Select
              items={Object.fromEntries(
                minuteOptions(parts.minute).map((minute) => [minute, minute]),
              )}
              onValueChange={(minute) =>
                change({ ...cadence, time: `${parts.hour}:${minute}` })
              }
              value={parts.minute}
            >
              <SelectTrigger aria-label={t("Minute")} className="w-[4.5rem]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {minuteOptions(parts.minute).map((minute) => (
                    <SelectItem key={minute} value={minute}>
                      {minute}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </span>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t("This schedule is changed by asking the agent.")}
        </p>
      )}
      {save.error ? (
        <p className="text-destructive text-xs" role="alert">
          {save.error.message}
        </p>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {scheduleWords(routine)} · {routine.timezone}
        {routine.cron ? (
          <>
            {" · "}
            {t("Cron")}{" "}
            <code className="font-mono" data-testid="cron-text">
              {routine.cron}
            </code>
          </>
        ) : null}
      </p>
    </section>
  );
}

const RUN_WORD: Record<RoutineRunRecord["status"], string> = {
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  waiting: "Waiting for you",
};

/** The latest firing: how it ended, when, how long, on what model, and where it posted. */
function LatestRun({
  routine,
  bot,
  action,
}: {
  routine: RoutineRecord;
  bot: AgentProfile | undefined;
  /** Run now, drawn beside the heading. */
  action: React.ReactNode;
}) {
  const { t } = useTranslation();
  const runs = useRoutineRuns(routine.id);
  const model = useBotModel(routine.agentId, bot);
  const latest = runs.data?.[0];
  const failed = latest?.status === "failed";
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium text-sm">{t("Latest run")}</h3>
        {action}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {latest ? (
          <span
            className={cn(
              "inline-flex flex-wrap items-center gap-x-1.5 text-xs",
              failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            <span className="font-medium text-foreground">
              {t(RUN_WORD[latest.status])}
            </span>
            <span>{whenText(latest.startedAt)}</span>
            {durationText(latest.startedAt, latest.finishedAt) ? (
              <span>· {durationText(latest.startedAt, latest.finishedAt)}</span>
            ) : null}
            {model?.model ? <span>· {modelName(model.model)}</span> : null}
          </span>
        ) : null}
      </div>
      {runs.isPending ? null : latest ? (
        <>
          {latest.error ? (
            <p className="text-destructive text-sm">
              {t(routineReasonKey(latest.error))}
            </p>
          ) : latest.summary ? (
            // What the Bot did (or, for a run that failed, the short cause), in the words the server
            // kept: redacted and capped there, shown whole here.
            <>
              <p
                className={cn(
                  "text-sm leading-relaxed",
                  failed ? "text-destructive" : "",
                )}
                data-testid="latest-run-summary"
              >
                {routineFailureSummary(latest.summary)}
              </p>
              {routineConnectPrompt(latest.summary) ? (
                <Link
                  className="w-fit text-(--text-strong) text-xs underline underline-offset-2"
                  to="/connections"
                >
                  {t("Reconnect")}
                </Link>
              ) : null}
            </>
          ) : null}
          {routine.channel.gone ? null : (
            <p className="text-muted-foreground text-xs">
              {t(failed ? "Failed in" : "Posted to")}{" "}
              <Link
                className="text-foreground underline-offset-2 hover:underline"
                params={{ channelId: routine.channel.id }}
                to="/channel/$channelId"
              >
                {routine.channel.title ?? t("Untitled conversation")}
              </Link>
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground text-sm">{t("No runs yet.")}</p>
      )}
    </section>
  );
}

/**
 * One routine: its name, when it runs and when next, what it reaches and where it posts, and how
 * its last twelve runs went. Opening it shows the latest run, the instructions and the schedule.
 */
export function RoutineRow({
  routine,
  bot,
  showBot,
  open,
  onToggle,
  onEnabledChange,
  enabledPending,
  onRunNow,
  runPending,
  onDelete,
  deleteLabel,
  history,
  wide = true,
}: {
  routine: RoutineRecord;
  bot: AgentProfile | undefined;
  showBot: boolean;
  open: boolean;
  onToggle: () => void;
  onEnabledChange: (next: boolean) => void;
  enabledPending: boolean;
  onRunNow: () => void;
  runPending: boolean;
  onDelete: () => void;
  deleteLabel: string;
  /** The run list, drawn in the open panel. */
  history: React.ReactNode;
  /** Whether the grid has two columns: an open card spans both there, and only there. */
  wide?: boolean;
}) {
  const { t } = useTranslation();
  /*
   * THE CARD'S TOP SAID "EXECUTANDO…" FOREVER (#559). The list page's `lastRun` is read when the
   * page opens and never again; the run's own read is polled every 5 s, and it is where the
   * outcome already was ("Concluída hoje 14:12 · 5 s"). An open last run (or an open card, whose
   * panel reads the history anyway) uses that read, so a finished run replaces the spinner as soon
   * as the poll sees it.
   */
  const runs = useRoutineRuns(
    routine.id,
    open || routine.lastRun?.status === null,
  );
  const latest = runs.data?.[0];
  const finishedLatest =
    latest && latest.status !== "running" && latest.status !== "waiting"
      ? latest
      : null;
  const effectiveLast: RoutineRecord["lastRun"] = finishedLatest
    ? {
        // Narrowed by the assignment above; the cast keeps the union from widening back.
        status: finishedLatest.status as "succeeded" | "failed" | "skipped",
        at: finishedLatest.finishedAt ?? finishedLatest.startedAt,
        summary: finishedLatest.summary ?? null,
      }
    : routine.lastRun;
  const effectiveRecent =
    finishedLatest === null
      ? routine.recentRuns
      : [
          {
            status: finishedLatest.status as "succeeded" | "failed" | "skipped",
            startedAt: finishedLatest.startedAt,
            finishedAt: finishedLatest.finishedAt,
            summary: finishedLatest.summary ?? null,
          },
          ...(routine.recentRuns ?? []).filter(
            (run) => run.startedAt !== finishedLatest.startedAt,
          ),
        ].slice(0, 12);
  const name = routine.title || suggestedRoutineName(routine.instruction);
  const schedule = routine.firesOnce
    ? routineScheduleLine(routine)
    : scheduleWords(routine);
  const oneShotDone = isOneShotDone(routine);
  const due = routine.nextRunAt
    ? new Date(routine.nextRunAt).getTime() <= Date.now()
    : false;
  const until = routine.nextRunAt ? untilText(routine.nextRunAt) : null;
  const next = oneShotDone
    ? t("Done", { context: "routine" })
    : !routine.enabled
      ? t("Paused")
      : due || until === null
        ? t("Due")
        : t("Next run in {{when}}", { when: until });
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card transition-colors",
        open && wide ? "min-[900px]:col-span-2" : "",
      )}
      data-enabled={routine.enabled ? "true" : "false"}
      data-testid="routine-row"
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <button
            aria-expanded={open}
            className={cn(
              "inline-flex min-w-0 items-center gap-1.5 rounded-md text-left font-medium text-base",
              routine.enabled ? "" : "text-muted-foreground",
            )}
            onClick={onToggle}
            type="button"
          >
            <span className="truncate" data-slot="item-title" title={name}>
              {name}
            </span>
            <IconChevronDown
              aria-hidden="true"
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform",
                open ? "rotate-180" : "",
              )}
            />
          </button>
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
        </div>

        <p
          className={cn(
            "text-muted-foreground text-sm",
            routine.enabled ? "" : "opacity-70",
          )}
        >
          {schedule}{" "}
          {/* The separator and the state stay together, so a long schedule wraps before the dot. */}
          <span className="whitespace-nowrap">
            <span aria-hidden="true">·</span>{" "}
            <span className="text-foreground">{next}</span>
          </span>
        </p>

        <div
          className={cn(
            "flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2",
            routine.enabled ? "" : "opacity-70",
          )}
        >
          <Flow bot={bot} routine={routine} showBot={showBot} />
          <span className="flex shrink-0 flex-col items-end gap-1.5">
            <LastRunLabel last={effectiveLast} routine={routine} />
            <RunStrip recentRuns={effectiveRecent} routine={routine} />
          </span>
        </div>
      </div>

      {open ? (
        <div className="flex flex-col gap-5 rounded-b-xl border-t bg-muted/30 p-4 sm:p-5">
          <LatestRun
            action={
              <Button
                aria-label={t("Run the routine scheduled {{schedule}} now", {
                  schedule,
                })}
                disabled={!routine.enabled || runPending}
                onClick={onRunNow}
                size="sm"
                title={
                  routine.enabled
                    ? t(
                        "Runs it now, for real. The agent does the work and posts in the conversation.",
                      )
                    : t("This routine is paused. Turn it on first.")
                }
                type="button"
                variant="outline"
              >
                <IconPlayerPlay />
                {t("Run now")}
              </Button>
            }
            bot={bot}
            routine={routine}
          />
          <section className="flex flex-col gap-1.5">
            <h3 className="font-medium text-sm">{t("Instructions")}</h3>
            <p className="whitespace-pre-wrap text-sm leading-relaxed">
              {routine.instruction}
            </p>
          </section>
          <ScheduleEditor routine={routine} />
          {history}
          <div className="flex justify-end">
            <Button
              aria-label={deleteLabel}
              onClick={onDelete}
              size="sm"
              type="button"
              variant="ghost"
            >
              <IconTrash />
              {t("Delete")}
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Used where the state of the open runs list needs a title of its own. */
export function HistoryHeading() {
  const { t } = useTranslation();
  return <h3 className="font-medium text-sm">{t("History")}</h3>;
}
