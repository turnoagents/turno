import {
  IconCircleCheck,
  IconCircleDashed,
  IconCircleX,
  IconLoader2,
  IconMessageCircle,
  IconPlayerPlay,
  IconPlug,
  IconRefresh,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { PanelProp } from "@/components/layout/detail-panel";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import i18n from "@/i18n";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  routineConnectPrompt,
  routineFailureSummary,
} from "@/lib/routines/failure-text";
import {
  agentNameOf,
  isOneShotDone,
  nextRunText,
  routineScheduleLine,
} from "@/lib/routines/list";
import type { RoutineRecord, RoutineRunRecord } from "@/lib/routines/queries";
import { routineReasonKey } from "@/lib/routines/reason-words";
import { durationText, whenText, whenTextPanel } from "@/lib/routines/row";
import { cn } from "@/lib/utils";
import { useRoutineRuns } from "./use-routine-runs";

/** Which of the two tabs the column shows. Kept in the URL beside the routine's id. */
export type RoutinePanelTab = "overview" | "history";

const RUN_WORD: Record<RoutineRunRecord["status"], string> = {
  running: "Running",
  succeeded: "Completed",
  failed: "Failed",
  skipped: "Skipped",
  waiting: "Waiting for you",
};

function runIcon(run: RoutineRunRecord) {
  const className = "size-4 shrink-0";
  if (run.status === "failed")
    return (
      <IconCircleX
        aria-hidden="true"
        className={cn(className, "text-destructive")}
        stroke={1.75}
      />
    );
  if (run.status === "running")
    return (
      <IconLoader2
        aria-hidden="true"
        className={cn(className, "animate-spin text-muted-foreground")}
        stroke={1.75}
      />
    );
  if (run.status === "skipped")
    return (
      <IconCircleDashed
        aria-hidden="true"
        className={cn(className, "text-(--text-faint)")}
        stroke={1.75}
      />
    );
  return (
    <IconCircleCheck
      aria-hidden="true"
      className={cn(className, "text-emerald-600 dark:text-emerald-400")}
      stroke={1.75}
    />
  );
}

function RunDuration({ run }: { run: RoutineRunRecord }) {
  const { t } = useTranslation();
  const duration = durationText(run.startedAt, run.finishedAt);
  if (run.status === "failed")
    return (
      <span className="text-(--text-danger)">
        {duration ? t("Failed after {{duration}}", { duration }) : t("Failed")}
      </span>
    );
  if (run.status === "running") return <span>{t("Running…")}</span>;
  // Figma 141:348639: a skipped firing says why it did not run, never how long it "took".
  if (run.status === "skipped")
    return (
      <span>
        {run.error
          ? t("Skipped: {{reason}}", {
              reason: t(routineReasonKey(run.error)),
            })
          : t("Skipped")}
      </span>
    );
  return (
    <span>
      {duration
        ? t("Completed in {{duration}}", { duration })
        : t(RUN_WORD[run.status])}
    </span>
  );
}

/** The run's own conversation, else where the routine reports — the same rule the list uses. */
function runChannelId(routine: RoutineRecord, run: RoutineRunRecord): string {
  return run.executionChannelId ?? routine.channel.id;
}

function OpenConversationLink({
  channelId,
  disabled = false,
  tone = "row",
}: {
  channelId: string;
  disabled?: boolean;
  /** Figma: a plain press on a History row, the brand link with its mark under the last run. */
  tone?: "row" | "link";
}) {
  const { t } = useTranslation();
  if (disabled) return null;
  return (
    <Button
      className={
        tone === "link"
          ? "h-6 px-2.5 text-(--text-brand) text-[12.5px] hover:text-(--text-brand)"
          : "h-7 shrink-0 px-3 font-medium text-(--text-strong) text-[12.5px]"
      }
      render={(props) => (
        <Link {...props} params={{ channelId }} to="/channel/$channelId" />
      )}
      size="sm"
      variant="ghost"
    >
      {tone === "link" ? <IconMessageCircle /> : null}
      {t("Open conversation")}
    </Button>
  );
}

/**
 * The run's outcome and its one way out. A failed run says why (the stored code translated here)
 * and offers Run now; a Bot that could not be reached also offers its Setup page, which is where the
 * address is fixed.
 */
function RunFailure({
  onRetry,
  retryDisabled,
  routine,
  run,
}: {
  onRetry: () => void;
  /** A paused routine never runs: the server would refuse the retry. */
  retryDisabled: boolean;
  routine: RoutineRecord;
  run: RoutineRunRecord;
}) {
  const { t } = useTranslation();
  const reason = routineFailureSummary(run.summary) ?? null;
  const connect = routineConnectPrompt(run.summary);
  return (
    <div className="flex flex-col gap-2 text-[12.5px]">
      <p className="min-w-0 text-(--text-default) leading-[18px]">
        {run.error
          ? t(routineReasonKey(run.error))
          : (reason ?? t("This run failed."))}
      </p>
      <div className="flex flex-wrap items-center gap-2 pl-[26px]">
        {connect ? (
          <Link
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-(--border-default) bg-(--bg-canvas) pr-3 pl-2.5 font-medium text-(--text-strong) text-[12.5px] hover:bg-(--bg-hover)"
            to="/connections"
          >
            <IconPlug aria-hidden="true" className="size-3.5" stroke={1.75} />
            {t("Reconnect {{app}}", { app: connect.title })}
          </Link>
        ) : null}
        <Button
          className="h-7 gap-1.5 pr-3 pl-2.5 font-medium text-(--text-strong) text-[12.5px]"
          disabled={retryDisabled}
          onClick={onRetry}
          size="sm"
          title={
            retryDisabled
              ? t("This routine is paused. Turn it on first.")
              : undefined
          }
          type="button"
          variant="ghost"
        >
          <IconRefresh className="size-3.5" />
          {t("Try again", { context: "routine" })}
        </Button>
        {run.error === "agent_unreachable" ? (
          <Link
            className="inline-flex h-7 items-center rounded-md px-2.5 font-medium text-[12.5px] text-(--text-strong) underline-offset-2 hover:underline"
            params={{ agentId: routine.agentId }}
            to="/bots/$agentId/setup"
          >
            {t("Check the agent's setup")}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One routine in its column: state and Run now at the top, two tabs, and the approved overview or
 * history under them. The header (face, name, menu, close) belongs to the column itself.
 */
export function RoutinePanelBody({
  bot,
  enabledPending,
  mainChannelId,
  onEdit,
  onRunNow,
  onTabChange,
  onToggle,
  routine,
  runPending,
  tab,
}: {
  bot: AgentProfile | undefined;
  enabledPending: boolean;
  /** The conversation the agent lives in, when the roster already holds it. */
  mainChannelId?: string;
  onEdit: () => void;
  onRunNow: () => void;
  onTabChange: (tab: RoutinePanelTab) => void;
  onToggle: (next: boolean) => void;
  routine: RoutineRecord;
  runPending: boolean;
  tab: RoutinePanelTab;
}) {
  const { t } = useTranslation();
  const runs = useRoutineRuns(routine.id);
  const latest = runs.data?.[0];
  const [allRuns, setAllRuns] = useState(false);
  const schedule = routineScheduleLine(routine);
  const oneShotDone = isOneShotDone(routine);
  /*
   * The panel's own line is the routine's state, not its last outcome: the design keeps "Active ·
   * next …" here even when the previous run failed, and the red belongs to the latest-run card and
   * the History tab.
   */
  const status = oneShotDone
    ? t("Done", { context: "routine" })
    : !routine.enabled
      ? t("Paused", { context: "routine" })
      : latest?.status === "running"
        ? t("Running…")
        : routine.nextRunAt
          ? t("Active · next {{when}}", {
              when: nextRunText(routine.nextRunAt),
            })
          : t("Done", { context: "routine" });
  const failed = latest?.status === "failed";
  const historyShown = allRuns
    ? (runs.data ?? [])
    : (runs.data ?? []).slice(0, 8);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-4 py-3">
        {oneShotDone ? null : (
          <Switch
            aria-label={t("Enable the routine scheduled {{schedule}}", {
              schedule,
            })}
            checked={routine.enabled}
            disabled={enabledPending}
            onCheckedChange={onToggle}
          />
        )}
        <span
          className="ml-0.5 min-w-0 flex-1 text-(--text-default) text-[13px] max-sm:whitespace-normal max-sm:leading-snug sm:truncate"
          data-testid="panel-status"
        >
          {status}
        </span>
        <Button
          aria-label={t("Run the routine scheduled {{schedule}} now", {
            schedule,
          })}
          // Figma 150:313820: 32 tall, 13 px, a 14 px icon.
          className="h-8 gap-1.5 rounded-[8px] pr-3 pl-2.5 font-medium text-[13px] [&_svg]:size-3.5"
          disabled={!routine.enabled || runPending}
          onClick={onRunNow}
          size="sm"
          type="button"
          variant="outline"
        >
          {runPending ? (
            <IconLoader2 className="animate-spin" />
          ) : (
            <IconPlayerPlay />
          )}
          {t("Run now")}
        </Button>
      </div>

      <Tabs
        className="shrink-0 gap-0 border-b px-4"
        onValueChange={(value) => onTabChange(value as RoutinePanelTab)}
        value={tab}
      >
        <TabsList
          aria-label={t("Routine")}
          className="h-[39px] gap-5 bg-transparent p-0 group-data-horizontal/tabs:h-[39px]"
          variant="line"
        >
          <TabsTrigger
            className="px-0 text-[13px] group-data-horizontal/tabs:after:bottom-[-2px]"
            value="overview"
          >
            {t("Overview")}
          </TabsTrigger>
          <TabsTrigger
            className="px-0 text-[13px] group-data-horizontal/tabs:after:bottom-[-2px]"
            value="history"
          >
            {t("History")}
            {runs.data ? (
              <span className="text-(--text-faint) text-xs">
                {runs.data.length}
              </span>
            ) : null}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-6">
        {tab === "overview" ? (
          <div className="flex flex-col gap-[22px]">
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 font-semibold text-(--text-muted) text-xs">
                  {t("Instructions")}
                </h3>
                <Button
                  className="h-6 px-2.5 text-[12.5px] text-(--text-brand) hover:text-(--text-brand)"
                  onClick={onEdit}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("Edit")}
                </Button>
              </div>
              <div className="rounded-lg border border-(--border-default) bg-(--bg-sunken) px-3 py-[9px] text-[13px] text-(--text-default) leading-[19px] whitespace-pre-wrap">
                {routine.instruction}
              </div>
            </section>

            <section className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 font-semibold text-(--text-muted) text-xs">
                  {t("Schedule")}
                </h3>
                <Button
                  className="h-6 px-2.5 text-[12.5px] text-(--text-brand) hover:text-(--text-brand)"
                  onClick={onEdit}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("Edit")}
                </Button>
              </div>
              <PanelProp label={t("Repeats")}>{schedule}</PanelProp>
              {routine.createdAt ? (
                <PanelProp label={t("Started on")}>
                  {(() => {
                    const at = new Date(routine.createdAt);
                    const date = new Intl.DateTimeFormat(i18n.language, {
                      day: "numeric",
                      month: "short",
                    }).format(at);
                    if (!i18n.language.startsWith("pt")) return date;
                    const clock = new Intl.DateTimeFormat(i18n.language, {
                      hour: "numeric",
                      minute: "2-digit",
                    }).format(at);
                    return `${date} de ${clock}`;
                  })()}
                </PanelProp>
              ) : null}
              <PanelProp label={t("Next", { context: "routine" })}>
                {oneShotDone
                  ? t("Done", { context: "routine" })
                  : routine.enabled && routine.nextRunAt
                    ? nextRunText(routine.nextRunAt)
                    : t("Paused", { context: "routine" })}
              </PanelProp>
            </section>

            <section className="flex flex-col gap-0.5">
              <h3 className="font-semibold text-(--text-muted) text-xs leading-[15px]">
                {t("Agent and conversation")}
              </h3>
              <PanelProp label={t("Agent")}>
                <Link
                  className="inline-flex min-w-0 items-center gap-2 hover:underline"
                  params={{ agentId: routine.agentId }}
                  to="/bots/$agentId"
                >
                  {bot ? (
                    <AgentFace
                      imageUrl={bot.avatarImageUrl}
                      name={bot.name}
                      seed={bot.avatarSeed}
                      size={18}
                    />
                  ) : null}
                  <span className="truncate">{agentNameOf(bot)}</span>
                </Link>
              </PanelProp>
              <PanelProp label={t("Publishes in")}>
                {routine.channel.gone ? (
                  <span className="text-destructive">
                    {t("Conversation deleted")}
                  </span>
                ) : routine.dedicatedChannel ? (
                  t("A new conversation each time")
                ) : mainChannelId !== undefined &&
                  routine.channel.id === mainChannelId ? (
                  t("{{name}}'s main conversation", {
                    name: agentNameOf(bot),
                  })
                ) : (
                  <Link
                    className="block truncate hover:underline"
                    params={{ channelId: routine.channel.id }}
                    to="/channel/$channelId"
                  >
                    {routine.channel.title === "New conversation"
                      ? t("Untitled conversation")
                      : (routine.channel.title ?? t("Untitled conversation"))}
                  </Link>
                )}
              </PanelProp>
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="font-semibold text-(--text-muted) text-xs leading-[15px]">
                {t("Latest run")}
              </h3>
              {runs.isPending ? null : latest ? (
                <div
                  className={cn(
                    "flex flex-col gap-1.5 rounded-[8px] border px-3 pt-[11px] pb-3",
                    failed
                      ? "border-destructive/20 bg-(--tint-danger)"
                      : "border-border",
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    {runIcon(latest)}
                    <p className="min-w-0 flex-1 font-medium text-[12.5px] text-(--text-strong) leading-[15px]">
                      {t(RUN_WORD[latest.status], { context: "run" })} ·{" "}
                      {whenTextPanel(latest.startedAt)}
                      {durationText(latest.startedAt, latest.finishedAt)
                        ? ` · ${durationText(latest.startedAt, latest.finishedAt)}`
                        : ""}
                    </p>
                  </div>
                  {latest.error ? (
                    <p className="text-destructive text-[13px] leading-[19px]">
                      {t(routineReasonKey(latest.error))}
                    </p>
                  ) : latest.summary ? (
                    <p className="text-(--text-default) text-[13px] leading-[19px]">
                      {routineFailureSummary(latest.summary)}
                    </p>
                  ) : null}
                  {routineConnectPrompt(latest.summary) ? (
                    <Link
                      className="inline-flex h-7 w-fit items-center rounded-md border border-border px-2.5 font-medium text-[12.5px] text-(--text-strong) hover:bg-muted"
                      to="/connections"
                    >
                      {t("Reconnect")}
                    </Link>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <OpenConversationLink
                      channelId={runChannelId(routine, latest)}
                      tone="link"
                      disabled={
                        routine.channel.gone && !latest.executionChannelId
                      }
                    />
                  </div>
                </div>
              ) : (
                <p className="text-(--text-muted) text-[13px]">
                  {t("No runs yet.")}
                </p>
              )}
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {runs.isPending ? null : runs.error ? (
              <p className="text-destructive text-sm" role="alert">
                {runs.error.message}
              </p>
            ) : (runs.data ?? []).length === 0 ? (
              <p className="text-(--text-muted) text-[13px]">
                {t("No runs yet.")}
              </p>
            ) : (
              <>
                {historyShown.map((run) => (
                  <div
                    className={cn(
                      "flex flex-col gap-2 rounded-lg px-3 py-2.5",
                      run.status === "failed" ? "bg-(--tint-danger)" : "",
                    )}
                    key={run.id}
                    data-testid="run-row"
                  >
                    <div className="flex items-center gap-2.5">
                      {runIcon(run)}
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="font-medium text-[13px] text-(--text-strong) first-letter:uppercase">
                          {whenText(run.startedAt)}
                        </span>
                        <span className="text-(--text-muted) text-[12px]">
                          <RunDuration run={run} />
                        </span>
                      </div>
                      <OpenConversationLink
                        channelId={runChannelId(routine, run)}
                        disabled={
                          routine.channel.gone && !run.executionChannelId
                        }
                      />
                    </div>
                    {run.status === "failed" ? (
                      <RunFailure
                        onRetry={onRunNow}
                        retryDisabled={!routine.enabled}
                        routine={routine}
                        run={run}
                      />
                    ) : run.summary ? (
                      <p className="pl-[26px] text-(--text-default) text-[12.5px] leading-[18px]">
                        {routineFailureSummary(run.summary)}
                      </p>
                    ) : null}
                  </div>
                ))}
                {!allRuns && (runs.data?.length ?? 0) > 8 ? (
                  <Button
                    className="self-start text-(--text-brand) hover:text-(--text-brand)"
                    onClick={() => setAllRuns(true)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("See all {{count}} runs", {
                      count: runs.data?.length ?? 0,
                    })}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
