import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PageCard, PageSection } from "@/components/layout/page-shell";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { formatBrl, formatUsd } from "@/lib/usage/format";
import { budgetState, byAgent, limitAsTyped } from "@/lib/usage/model";
import {
  adminUsageQueryOptions,
  myUsageQueryOptions,
} from "@/lib/usage/queries";
import { cn } from "@/lib/utils";
import { UsageNotice } from "./parts";

/**
 * This month's spend of one agent against its limit, on the agent's own page.
 *
 * Drawn only when the agent has a limit that is on: an agent with none has nothing to compare. An
 * administrator reads the deployment's numbers and may change the limit; anybody else reads their
 * own and is told who raises it.
 */
export function AgentBudgetCard({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const user = useQuery(currentUserQueryOptions());
  const isAdmin = user.data?.role === "admin";
  const admin = useQuery({
    ...adminUsageQueryOptions(),
    enabled: isAdmin,
  });
  const mine = useQuery({ ...myUsageQueryOptions(), enabled: !isAdmin });
  const data = isAdmin ? admin.data : mine.data;
  if (!data) return null;
  const agent = byAgent(
    data.rows.filter((row) => row.agentId === agentId),
    data.budgets,
  )[0];
  const budget = data.budgets.find((entry) => entry.agentId === agentId);
  // An agent with no spend this month still has its limit to show.
  const spent = budget?.spentMicroUsd ?? agent?.spentMicroUsd ?? 0;
  const { state, share } = budgetState(budget, spent);
  if (state === "off" || !budget) return null;
  // An agent that only runs on a subscription has nothing to count against a limit.
  if (agent && agent.planCalls > 0 && agent.calls === agent.planCalls)
    return null;
  const typed = limitAsTyped(budget);
  const fx = data.fx;
  const inBrl = typed?.currency === "brl" && fx !== null;
  const spentText = inBrl
    ? formatBrl((spent * (fx?.brlPerUsdE4 ?? 0)) / 10_000, locale)
    : formatUsd(spent, locale);
  const limitText = inBrl
    ? formatBrl(typed?.micro ?? 0, locale)
    : formatUsd(budget.monthlyLimitMicroUsd ?? 0, locale);
  const percent = Math.round(share * 100);
  const where = t("Admin › Usage and costs");
  return (
    <PageSection
      action={
        isAdmin ? (
          <Link
            className="text-(--brand-accent) text-sm underline-offset-2 hover:underline"
            to="/admin/usage"
          >
            {t("Change limit")}
          </Link>
        ) : null
      }
      className="max-w-xl"
      title={t("Spent this month")}
    >
      <PageCard className="mt-4">
        <p className="mt-2 font-semibold text-2xl tracking-tight tabular-nums">
          {spentText}{" "}
          <span className="font-normal text-base text-muted-foreground">
            {t("of {{limit}}", { limit: limitText })}
          </span>
        </p>
        <div
          aria-label={t("Limit used")}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={Math.min(percent, 100)}
          className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
        >
          <div
            className={cn(
              "h-full rounded-full",
              state === "reached"
                ? "bg-destructive"
                : state === "near"
                  ? "bg-amber-500"
                  : "bg-(--brand-accent)",
            )}
            style={{ width: `${Math.min(percent, 100)}%` }}
          />
        </div>
        <p className="mt-2 text-muted-foreground text-sm tabular-nums">
          {t("{{percent}}% of the limit", { percent })}
        </p>
        {state === "near" || state === "reached" ? (
          <div className="mt-3">
            <UsageNotice tone={state === "reached" ? "bad" : "warn"}>
              {state === "reached"
                ? isAdmin
                  ? t(
                      "This agent reached its monthly limit. Raise it in {{where}}.",
                      { where },
                    )
                  : t(
                      "This agent reached its monthly limit. Ask whoever administers to raise it in {{where}}.",
                      { where },
                    )
                : isAdmin
                  ? t("Close to the limit. You can raise it in {{where}}.", {
                      where,
                    })
                  : t(
                      "Close to the limit. Whoever administers can raise it in {{where}}.",
                      { where },
                    )}
            </UsageNotice>
          </div>
        ) : null}
      </PageCard>
    </PageSection>
  );
}
