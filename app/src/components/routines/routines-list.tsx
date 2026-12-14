import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IconClockCycle } from "@/components/icons/clock-cycle";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { RestartDialog } from "@/components/settings/restart-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type DeleteQuestion, deleteQuestion } from "@/lib/delete-question";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { restartOpenBotMutationOptions } from "@/lib/desktop/mutations";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { shownRoutineEnabled } from "@/lib/in-background";
import { relativeTime } from "@/lib/relative-time";
import { routineFailureSummary } from "@/lib/routines/failure-text";
import {
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  nothingIsFiring,
  type RoutineRecord,
  type RoutineRunRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { routineReasonKey } from "@/lib/routines/reason-words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { RoutineRow } from "./routine-row";
import { useRoutinesBulk } from "./routines-bulk";
import { useRoutineRuns } from "./use-routine-runs";

const RUN_STATUS: Record<
  RoutineRunRecord["status"],
  { text: string; dot: string; className: string }
> = {
  running: {
    text: "Running",
    dot: "animate-pulse bg-muted-foreground",
    className: "",
  },
  succeeded: { text: "Succeeded", dot: "bg-emerald-500", className: "" },
  failed: {
    text: "Failed",
    dot: "bg-destructive",
    className: "text-destructive",
  },
  skipped: {
    text: "Skipped",
    dot: "bg-amber-500",
    className: "text-amber-600 dark:text-amber-500",
  },
  waiting: { text: "Waiting for you", dot: "bg-sky-500", className: "" },
};

/** How many firings the open row lists before "Show all". */
const HISTORY_SHOWN = 5;

/** Every firing of one routine, newest first, each linking to the thread it ran in. */
function RoutineRuns({ routine }: { routine: RoutineRecord }) {
  const { t } = useTranslation();
  const runs = useRoutineRuns(routine.id);
  const [all, setAll] = useState(false);
  // Pending renders nothing: "No runs yet." would otherwise flash for the fetch.
  if (runs.isPending) return null;
  if (runs.error)
    return (
      <p className="text-destructive text-xs" role="alert">
        {runs.error.message}
      </p>
    );
  if (!runs.data?.length)
    return <p className="text-muted-foreground text-xs">{t("No runs yet.")}</p>;
  return (
    <>
      <ul className="flex w-full flex-col gap-1.5">
        {(all ? runs.data : runs.data.slice(0, HISTORY_SHOWN)).map((run) => {
          /*
           * An outcome this build does not know reads as nothing at all, not as "Skipped": the
           * newest server may add one, and calling somebody's successful run skipped is a lie
           * (adapted from CopilotKit/OpenBot, MIT, `runStatusOf` in routine-runs.tsx).
           */
          const status = RUN_STATUS[run.status];
          return (
            <li
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
              key={run.id}
            >
              {status ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5",
                    status.className,
                  )}
                >
                  <span className={cn("size-1.5 rounded-full", status.dot)} />
                  {t(status.text)}
                </span>
              ) : null}
              <span className="text-muted-foreground">
                {run.source === "run_now"
                  ? t("Manual")
                  : run.source === "trigger"
                    ? t("On a trigger")
                    : t("On schedule")}{" "}
                · {relativeTime(run.startedAt)}
              </span>
              {routine.channel.gone ? null : (
                <Link
                  className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  params={{
                    channelId: run.executionChannelId ?? routine.channel.id,
                  }}
                  to="/channel/$channelId"
                >
                  {i18n.t("Open conversation")}
                </Link>
              )}
              {run.error ? (
                <span className="basis-full text-muted-foreground">
                  {t(routineReasonKey(run.error))}
                </span>
              ) : run.summary ? (
                // One line, cut with the whole text in the tooltip.
                <span
                  className="basis-full truncate text-muted-foreground"
                  data-testid="run-summary"
                  title={routineFailureSummary(run.summary) ?? undefined}
                >
                  {routineFailureSummary(run.summary)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!all && runs.data.length > HISTORY_SHOWN ? (
        <Button
          className="self-start"
          onClick={() => setAll(true)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("Show all {{count}} runs", { count: runs.data.length })}
        </Button>
      ) : null}
    </>
  );
}

/**
 * The signed-in person's standing instructions: a switch to stop one taking effect, and a delete
 * that ends it for good.
 *
 * Scoped by `agentId` on a Bot's Routines page, unscoped on the Routines page. One query either way —
 * the list is owner-scoped and small, so the scope is a filter here rather than a second endpoint.
 */
export function RoutinesList({
  agentId,
  embedded = false,
  onNew,
}: {
  /** Show only the routines this Bot carries out. Absent shows all of the person's. */
  agentId?: string;
  /** Where the page section's own top margin is somebody else's spacing. */
  embedded?: boolean;
  onNew?: () => void;
} = {}) {
  const { t } = useTranslation();
  /** A question the catalog knows: the name is a value, so the sentence is translated. */
  const ask = (question: DeleteQuestion) => t(question.key, question.values);
  const solo = useIsSolo();
  const routines = useQuery(routinesQueryOptions());
  /* Names and faces for the Bot chip, hidden Bots included: a routine outlives hiding its Bot. */
  const shownBots = useQuery({
    ...agentListQueryOptions(),
    enabled: agentId === undefined,
  });
  const hiddenBots = useQuery({
    ...agentListQueryOptions(true),
    enabled: agentId === undefined,
  });
  const bots = new Map(
    [...(shownBots.data ?? []), ...(hiddenBots.data ?? [])].map((bot) => [
      bot.id,
      bot,
    ]),
  );
  const bulk = useRoutinesBulk();
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const deleteRoutine = useMutation(deleteRoutineMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  /** Which routine's run history is open. One at a time keeps the list scannable. */
  const [historyId, setHistoryId] = useState<string | null>(null);
  /** The routine a delete is being confirmed for, or null. Its own dialog rather than one per row. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const rows = (routines.data?.routines ?? []).filter(
    (row) => agentId === undefined || row.agentId === agentId,
  );
  const sweep = routines.data?.sweep;
  const noWorker = nothingIsFiring(sweep, rows.length);
  /*
   * "Close and open it again" was an instruction with no way out for somebody who does not know what
   * failed (BETA-UX-2 #13). In the desktop app the warning carries the action itself: Restart, which
   * brings the routine worker back. Anywhere else there is nothing to press, so the sentence stays.
   */
  const canRestart = solo && desktopShell() !== null;
  const restart = useMutation(restartOpenBotMutationOptions(queryClient));
  const [askingRestart, setAskingRestart] = useState(false);
  const confirming = rows.find((row) => row.id === confirmingId) ?? null;

  return (
    <PageSection className={embedded ? "mt-0" : undefined}>
      {bulk?.error || setEnabled.error || runNow.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {bulk?.error ?? setEnabled.error?.message ?? runNow.error?.message}
        </p>
      ) : null}

      {/* A fact about the deployment rather than a row to act on, so said as a sentence. */}
      {noWorker ? (
        <div
          className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2"
          role="alert"
        >
          <p className="min-w-0 flex-1 text-muted-foreground text-sm">
            <span className="font-medium text-amber-600 dark:text-amber-500">
              {i18n.t("Routines aren't running.")}
            </span>{" "}
            {sweep?.lastSweptAt
              ? i18n.t(
                  canRestart
                    ? "Turno last checked them {{when}}. None will run until it starts again."
                    : solo
                      ? "Turno last checked them {{when}}. None will run until it starts again. Close and open Turno again."
                      : "OpenBot last checked them {{when}}. None will run until it starts again. Ask an admin if this keeps happening.",
                  { when: relativeTime(sweep.lastSweptAt) },
                )
              : i18n.t(
                  canRestart
                    ? "Turno hasn't started running routines yet, so none of these will run."
                    : solo
                      ? "Turno hasn't started running routines yet, so none of these will run. Close and open Turno again."
                      : "OpenBot hasn't started running routines yet, so none of these will run. Ask an admin to set this up.",
                )}
          </p>
          {canRestart ? (
            <Button
              disabled={restart.isPending}
              onClick={() => setAskingRestart(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              {restart.isPending
                ? t("Restarting…")
                : t("Restart {{product}}", {
                    product: appConfig.brand.productName,
                  })}
            </Button>
          ) : null}
        </div>
      ) : null}
      <RestartDialog
        onConfirm={() => restart.mutate()}
        onOpenChange={setAskingRestart}
        open={askingRestart}
      />

      {/* Pending renders nothing: the empty-state sentence would otherwise flash for the fetch. */}
      {routines.isPending ? null : routines.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {i18n.t("Couldn't load your routines. Reload the page.")}
        </p>
      ) : rows.length === 0 ? (
        /*
         * One New routine on the screen (BETA-UX-2 #15). Every page that lists routines has it in its
         * own header, so the empty state offers a button only where there is none: the Bot's panel,
         * which hands its own `onNew`. Elsewhere it points at the header's, in a sentence.
         */
        <PageEmpty
          action={
            onNew ? (
              <Button onClick={onNew} variant="outline">
                {t("New routine")}
              </Button>
            ) : undefined
          }
          icon={IconClockCycle}
          title={
            agentId ? t("No routines for this agent yet") : t("No routines yet")
          }
        >
          {onNew
            ? t("Set a task and a time, and the agent does it on its own.")
            : t("Use New routine, at the top, to set a task and a time.")}
        </PageEmpty>
      ) : (
        /*
         * One card per routine, two to a line from 900 px. The old single card with divided rows
         * made every routine look like a field of the same form; a routine is a thing of its own,
         * with its own name, schedule, agent and state. The grid is the page's, not a row's:
         * opening a card spans both columns so its history keeps a readable measure.
         */
        <div className="mt-4" data-testid="routines-grid">
          <ul
            className={cn(
              "grid grid-cols-1 gap-3",
              // The conversation panel embeds this list in a narrow column; there, one card per
              // line whatever the window width. The page itself takes two columns from 900 px.
              embedded ? "" : "min-[900px]:grid-cols-2",
            )}
          >
            {rows.map((routine) => (
              <RoutineRow
                bot={bots.get(routine.agentId)}
                deleteLabel={ask(
                  deleteQuestion(routine.title ?? "", "Delete this routine?"),
                )}
                enabledPending={
                  bulk?.busy ||
                  (setEnabled.isPending &&
                    setEnabled.variables?.id === routine.id)
                }
                history={
                  <section className="flex flex-col gap-1.5">
                    <h3 className="font-medium text-sm">{t("History")}</h3>
                    <RoutineRuns routine={routine} />
                  </section>
                }
                key={routine.id}
                onDelete={() => {
                  deleteRoutine.reset();
                  setConfirmingId(routine.id);
                }}
                onEnabledChange={(next) =>
                  setEnabled.mutate(
                    { id: routine.id, enabled: next },
                    { onSuccess: () => bulk?.forget(routine.id) },
                  )
                }
                onRunNow={() => runNow.mutate(routine.id)}
                onToggle={() =>
                  setHistoryId(historyId === routine.id ? null : routine.id)
                }
                open={historyId === routine.id}
                runPending={runNow.isPending && runNow.variables === routine.id}
                routine={{
                  ...routine,
                  enabled: shownRoutineEnabled(routine, setEnabled),
                }}
                showBot={agentId === undefined}
                wide={!embedded}
              />
            ))}
          </ul>
        </div>
      )}

      {/*
       * One dialog for the whole list rather than one per row, keyed by which routine is being
       * confirmed. It names the schedule, not the id or the instruction, because the schedule is
       * the word a person reads first on the row and the one most likely to tell two routines apart
       * at a glance.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setConfirmingId(null);
        }}
        open={confirming !== null}
      >
        {/* The heavier backdrop, forced: opened from a Bot's dialog this stacks over it, and Base
            UI would otherwise render a nested dialog with no backdrop at all. */}
        <DialogContent overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-sm">
          <DialogHeader>
            <DialogTitle>
              {ask(
                deleteQuestion(confirming?.title ?? "", "Delete this routine?"),
              )}
            </DialogTitle>
            <DialogDescription>
              {i18n.t("This routine stops for good. You can't undo this.")}
            </DialogDescription>
          </DialogHeader>
          {deleteRoutine.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {deleteRoutine.error.message}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirmingId(null)}
              size="sm"
              type="button"
              variant="outline"
            >
              {i18n.t("Cancel")}
            </Button>
            <Button
              disabled={deleteRoutine.isPending}
              onClick={() => {
                if (!confirmingId) return;
                deleteRoutine.mutate(confirmingId, {
                  onSuccess: () => setConfirmingId(null),
                });
              }}
              size="sm"
              type="button"
              variant="destructive"
            >
              {deleteRoutine.isPending ? t("Deleting…") : t("Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
