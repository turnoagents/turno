import { IconChevronRight } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { answerPersonQuestion, decideApproval } from "@/lib/approvals";
import { type MainRun, mainRunsQueryOptions } from "@/lib/channels/queries";
import { cn } from "@/lib/utils";

const STATUS_KEY: Record<MainRun["status"], string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
  needs_you: "Needs you",
};

/**
 * The card's answer box, for a run waiting on a person's words rather than on an approval (#327).
 *
 * The question belongs to the run's own execution thread; answering it here posts to the same
 * endpoint the inbox uses, which resumes the work in that conversation, not in the main one. The
 * main conversation only carries the card.
 */
function RunQuestion({ agentId, run }: { agentId: string; run: MainRun }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [answer, setAnswer] = useState("");
  const question = run.question;
  const send = useMutation({
    mutationFn: (text: string) =>
      answerPersonQuestion(question?.id ?? "", text),
    onSuccess: () => {
      setAnswer("");
      void queryClient.invalidateQueries({
        queryKey: [...mainRunsQueryOptions(agentId).queryKey],
      });
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
  if (!question) return null;
  const text = answer.trim();
  return (
    <form
      className="mt-1 mb-1 ml-3.5 flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (text && !send.isPending) send.mutate(text);
      }}
    >
      <p className="text-[12px] text-muted-foreground">{question.text}</p>
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("Your answer")}
          className="h-8 text-[13px]"
          onChange={(event) => setAnswer(event.target.value)}
          placeholder={t("Your answer")}
          value={answer}
        />
        <Button disabled={!text || send.isPending} size="sm" type="submit">
          {t("Send")}
        </Button>
      </div>
    </form>
  );
}

/**
 * The last executions of a Bot, above the main conversation's composer (#327).
 *
 * A compact strip rather than a block inside the transcript: the direct chat's messages
 * belong to the runtime, and the card is the run row itself. It follows the system's rule that an
 * execution is isolated and only a short, updated card reaches the main conversation.
 */
export function MainRunsBar({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const runs = useQuery(mainRunsQueryOptions(agentId));
  const queryClient = useQueryClient();
  const decide = useMutation({
    mutationFn: (input: { id: string; decision: "allow_once" | "deny" }) =>
      decideApproval(input.id, input.decision),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...mainRunsQueryOptions(agentId).queryKey],
      });
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
  const [all, setAll] = useState(false);
  const list = runs.data?.runs ?? [];
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, 3);
  return (
    <section
      aria-label={t("Executions")}
      className="mb-2 rounded-xl border border-border bg-card/70 px-3 py-2"
      data-testid="main-runs"
    >
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {t("Executions")}
        </span>
        {list.length > 3 ? (
          <button
            className="text-[11.5px] text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
            onClick={() => setAll((value) => !value)}
            type="button"
          >
            {all ? t("Show less") : t("See all")}
          </button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-1">
        {shown.map((run) => (
          <li className="min-w-0" key={run.id}>
            <div className="group flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-muted/60">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  run.status === "running" && "bg-amber-500",
                  run.status === "done" && "bg-emerald-500",
                  run.status === "failed" && "bg-red-500",
                  run.status === "skipped" && "bg-muted-foreground/50",
                  run.status === "needs_you" && "bg-(--brand-accent)",
                )}
              />
              <Link
                className="min-w-0 flex-1 truncate text-[13px]"
                params={{ channelId: run.executionChannelId }}
                to="/channel/$channelId"
              >
                {run.title}
              </Link>
              <span className="shrink-0 text-[11.5px] text-muted-foreground">
                {t(STATUS_KEY[run.status])}
              </span>
              <Link
                aria-label={t("See execution")}
                params={{ channelId: run.executionChannelId }}
                to="/channel/$channelId"
              >
                <IconChevronRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground/60 group-hover:text-foreground"
                />
              </Link>
            </div>
            {run.question ? (
              <RunQuestion agentId={agentId} run={run} />
            ) : run.status === "needs_you" &&
              run.waiting?.kind === "person_question" ? (
              <div className="mt-1 ml-3.5">
                <Link
                  className="text-[12px] text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
                  params={{ channelId: run.executionChannelId }}
                  to="/channel/$channelId"
                >
                  {t("Answer")}
                </Link>
              </div>
            ) : null}
            {run.status === "needs_you" &&
            run.waiting?.kind === "approval" &&
            typeof run.waiting?.requestId === "string" ? (
              <div className="mt-1 ml-3.5 flex items-center gap-2">
                <Button
                  disabled={decide.isPending}
                  onClick={() =>
                    decide.mutate({
                      id: run.waiting?.requestId as string,
                      decision: "allow_once",
                    })
                  }
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("Allow once")}
                </Button>
                <Button
                  disabled={decide.isPending}
                  onClick={() =>
                    decide.mutate({
                      id: run.waiting?.requestId as string,
                      decision: "deny",
                    })
                  }
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("Deny")}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {runs.isFetching ? (
        <span className="sr-only" role="status">
          {t("Updating executions")}
        </span>
      ) : null}
    </section>
  );
}
