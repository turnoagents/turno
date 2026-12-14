import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { routineFailureSummary } from "@/lib/routines/failure-text";
import {
  routineRunsQueryOptions,
  routinesQueryOptions,
} from "@/lib/routines/queries";

/**
 * A routine's failure, said in the conversation it was meant to post in (#603).
 *
 * A firing runs in an isolated archived conversation, so its failed run row lived only on the
 * routines page and the calendar: the origin conversation stayed empty, and the card said "Posted
 * to" even when nothing had been posted. The person who opens that conversation now reads what
 * happened and what to do, from the same run row, in their language, and the routine card links
 * here.
 */
export function RoutineFailureNotice({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const routines = useQuery(routinesQueryOptions());
  const routine = routines.data?.routines.find(
    (candidate) =>
      candidate.channel.id === channelId && !candidate.channel.gone,
  );
  const runs = useQuery({
    ...routineRunsQueryOptions(routine?.id ?? ""),
    enabled: routine !== undefined,
  });
  const latest = runs.data?.[0];
  if (!routine || latest?.status !== "failed") return null;
  const reason = routineFailureSummary(latest.summary ?? latest.error);
  return (
    <div
      className="mb-3 flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm"
      data-testid="routine-failure-notice"
      role="status"
    >
      <IconAlertTriangle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-destructive"
        stroke={1.75}
      />
      <div className="min-w-0">
        <p className="font-medium text-foreground">
          {t("The routine failed")}: {routine.title ?? routine.schedule}
        </p>
        {reason ? (
          <p className="mt-0.5 text-muted-foreground">{reason}</p>
        ) : null}
        <p className="mt-0.5 text-muted-foreground">
          {t(
            "If it keeps failing, check the routine's agent and its connection.",
          )}
        </p>
        <Link
          className="mt-1 inline-block text-xs text-foreground underline underline-offset-2"
          to="/routines"
        >
          {t("Open routines")}
        </Link>
      </div>
    </div>
  );
}
