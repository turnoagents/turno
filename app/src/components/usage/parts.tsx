import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace as AgentAvatar } from "@/components/agents/agent-face";
import {
  PageCard,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  formatBrl,
  formatCount,
  formatDay,
  formatTokens,
  formatUsd,
  oneOrMany,
} from "@/lib/usage/format";
import {
  type AgentUsage,
  budgetState,
  costKind,
  limitAsTyped,
  type PlanQuota,
  planQuotas,
  quotaReasonKey,
  type UsageEnvelope,
  type UsageFx,
} from "@/lib/usage/model";
import { cn } from "@/lib/utils";
import { remainingPercent, untilReset, WINDOW_LABEL } from "./plan-usage";

/**
 * The agent's face in the list. Its seed is not in the usage envelope, so the id stands in; the
 * picture a person added to a Bot is not in the envelope either (#376, D03), so the row reads the
 * roster that every screen around it already has, and draws the same face as the sidebar.
 */
export function AgentFace({ agent }: { agent: AgentUsage }) {
  const roster = useQuery(agentListQueryOptions());
  const picture = roster.data?.find(
    (bot) => bot.id === agent.agentId,
  )?.avatarImageUrl;
  // `AgentFace` already draws the chosen picture and falls back to the Turno face; this row only
  // had to hand it the picture.
  return (
    <AgentAvatar
      imageUrl={picture}
      name={agent.agentName}
      seed={agent.agentId}
      size={36}
    />
  );
}

/** A coloured note: what changed, and the way to fix it. */
export function UsageNotice({
  tone,
  children,
  action,
}: {
  tone: "warn" | "bad";
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-3 rounded-xl px-4 py-3 text-sm leading-snug",
        tone === "bad"
          ? "bg-destructive/10 text-destructive dark:text-red-300"
          : "bg-amber-500/15 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200",
      )}
      role={tone === "bad" ? "alert" : "status"}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

/**
 * What an agent cost, as the cell says it. R$ first and US$ under it; dollars alone with no rate on
 * file; "included in the plan" for a subscription; "unknown price" and never a zero for a model
 * nobody has priced.
 */
export function CostCell({
  agent,
  fx,
  locale,
  align = "right",
}: {
  agent: AgentUsage;
  fx: UsageFx;
  locale: string;
  align?: "left" | "right";
}) {
  const { t } = useTranslation();
  const kind = costKind(agent);
  const tokenCount = kind === "plan" ? agent.planTokens : agent.tokens;
  const tokens = t("{{tokens}} tokens", {
    count: tokenCount,
    tokens: formatTokens(tokenCount, locale),
    defaultValue: oneOrMany(
      tokenCount,
      "{{tokens}} token",
      "{{tokens}} tokens",
    ),
  });
  const side = align === "right" ? "items-end text-right" : "items-start";
  if (kind === "plan")
    return (
      <div className={cn("flex flex-col", side)}>
        <span className="font-medium">{t("Included in the plan")}</span>
        <span className="text-muted-foreground text-xs">{tokens}</span>
      </div>
    );
  if (kind === "unknown") {
    /*
     * NO CALL AT ALL IS NOT AN UNKNOWN PRICE (#376, D16). The admin list draws every Bot in the
     * workspace, so a Bot that never ran wore the same warning as a model nobody priced. With no
     * call there is nothing to price, and the cell says so quietly.
     */
    if (agent.calls === 0)
      return (
        <div className={cn("flex flex-col", side)}>
          <span className="text-muted-foreground">—</span>
          <span className="text-muted-foreground text-xs">{t("No calls")}</span>
        </div>
      );
    return (
      <div className={cn("flex flex-col gap-1", side)}>
        <Badge tone="caution">{t("Unknown price")}</Badge>
        <span className="text-muted-foreground text-xs">{tokens}</span>
      </div>
    );
  }
  return (
    <div className={cn("flex flex-col", side)}>
      {fx ? (
        <>
          <span className="font-semibold tabular-nums">
            {formatBrl(agent.costBrlMicro, locale)}
          </span>
          <span className="text-muted-foreground text-xs tabular-nums">
            {formatUsd(agent.costMicroUsd, locale)} · {tokens}
          </span>
        </>
      ) : (
        <>
          <span className="font-semibold tabular-nums">
            {formatUsd(agent.costMicroUsd, locale)}
          </span>
          <span className="text-muted-foreground text-xs">{tokens}</span>
        </>
      )}
      {kind === "partial" ? (
        <span className="mt-1">
          <Badge tone="caution">
            {t("{{calls}} calls without a price", {
              count: agent.unpricedCalls,
              calls: formatCount(agent.unpricedCalls, locale),
              defaultValue: oneOrMany(
                agent.unpricedCalls,
                "{{calls}} call without a price",
                "{{calls}} calls without a price",
              ),
            })}
          </Badge>
        </span>
      ) : null}
    </div>
  );
}

/** The month's limit for one agent: a bar, and what was spent of what, in the currency it was typed in. */
export function LimitBar({
  agent,
  fx,
  locale,
}: {
  agent: AgentUsage;
  fx: UsageFx;
  locale: string;
}) {
  const { t } = useTranslation();
  const { state, share } = budgetState(agent.budget, agent.spentMicroUsd);
  // A subscription never counts toward a limit, so it never draws one.
  if (state === "off" || !agent.budget || costKind(agent) === "plan")
    return null;
  const typed = limitAsTyped(agent.budget);
  const inBrl = typed?.currency === "brl" && fx !== null;
  // The limit's spend counts every person on the agent, so in reais it is today's rate on that sum.
  const spent = inBrl
    ? formatBrl(
        fx ? (agent.spentMicroUsd * fx.brlPerUsdE4) / 10_000 : 0,
        locale,
      )
    : formatUsd(agent.spentMicroUsd, locale);
  const limit = inBrl
    ? formatBrl(typed?.micro ?? 0, locale)
    : formatUsd(agent.budget.monthlyLimitMicroUsd ?? 0, locale);
  const percent = Math.round(share * 100);
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-state={state}>
      <div
        aria-label={t("Limit used")}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={Math.min(percent, 100)}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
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
      <span className="text-muted-foreground text-xs tabular-nums">
        {t("{{spent}} of {{limit}} · {{percent}}%", { spent, limit, percent })}
      </span>
    </div>
  );
}

/**
 * The month's spend as the headline says it: money when anything was priced, "unknown price" when
 * every paid call lacked one, "included in the plan" when everything ran on a subscription. A zero
 * is only ever a real zero: no calls at all.
 */
export function SpendHeadline({
  agents,
  totals,
  fx,
  locale,
}: {
  agents: AgentUsage[];
  totals: UsageEnvelope["totals"];
  fx: UsageFx;
  locale: string;
}) {
  const { t } = useTranslation();
  const kinds = agents.map(costKind);
  /*
   * NO CALLS IS A REAL ZERO (#376, D16). Every Bot in the roster has a row, and a Bot with no call
   * has `anyPriced: false`, which reads as "unknown price" — so a month with nothing in it said
   * "Unknown price" above "US$ 0,00 · 0 calls". Zero is the answer only when nothing was called.
   */
  if (totals.calls === 0)
    return <>{fx ? formatBrl(0, locale) : formatUsd(0, locale)}</>;
  const paid = kinds.some((kind) => kind === "priced" || kind === "partial");
  /*
   * A SUBSCRIPTION IS NOT A PRICE THAT IS MISSING (#376, D16). When every Bot ran on a plan, the
   * headline read "unknown price" as though something were broken, and the small line under it
   * said "US$ 0,00 · 14 calls". "Included in the plan" is the truthful sentence, and the calls are
   * still counted underneath.
   */
  if (!paid && kinds.length > 0 && kinds.every((kind) => kind === "plan"))
    return <>{t("Included in the plan")}</>;
  if (!paid && kinds.some((kind) => kind === "unknown"))
    return <>{t("Unknown price")}</>;
  return (
    <>
      {fx
        ? formatBrl(totals.costBrlMicro, locale)
        : formatUsd(totals.costMicroUsd, locale)}
    </>
  );
}

/** Shown beside the month's total when some calls had no price: the total can only be too low. */
export function UnderestimateNote({ calls }: { calls: number }) {
  const { t, i18n } = useTranslation();
  if (calls <= 0) return null;
  return (
    <span className="mt-1 block text-amber-800 text-xs dark:text-amber-300">
      {t("May be underestimated: {{calls}} calls have no price.", {
        count: calls,
        calls: new Intl.NumberFormat(i18n.language).format(calls),
        defaultValue: oneOrMany(
          calls,
          "May be underestimated: {{calls}} call has no price.",
          "May be underestimated: {{calls}} calls have no price.",
        ),
      })}
    </span>
  );
}

/** The summary figures at the top of a page: the month's spend, calls and tokens. */
export function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="p-4">
      <p className="text-muted-foreground text-sm">{label}</p>
      <p className="mt-1.5 font-semibold text-2xl tracking-tight tabular-nums">
        {value}
      </p>
      {note ? (
        <p className="mt-1 text-muted-foreground text-sm">{note}</p>
      ) : null}
    </div>
  );
}

/**
 * The figures of a page, in one box of the page's own frame (the same as a list of rows), side by
 * side and divided by hairlines, under a section title like any other section.
 */
export function StatGroup({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  return (
    <PageSection title={title}>
      <PageRows className="grid grid-cols-1 divide-y divide-border sm:grid-cols-[1.3fr_1fr_1fr] sm:divide-x sm:divide-y-0">
        {children}
      </PageRows>
    </PageSection>
  );
}

/** "câmbio de 11/11" when every row used one day's rate, "câmbios do mês" when it varied. */
export function fxNote(
  envelope: UsageEnvelope,
  locale: string,
  t: TFunction,
): string {
  const days = new Set(
    envelope.rows.map((row) => row.fxDay).filter((day): day is string => !!day),
  );
  if (days.size > 1) return t("exchange rates of the month");
  const day = [...days][0] ?? envelope.fx?.day;
  return day
    ? t("exchange rate of {{day}}", { day: formatDay(day, locale) })
    : "";
}

/** How long ago, in the person's language: "3 min ago". */
function ago(iso: string, locale: string): string {
  const minutes = Math.max(
    0,
    Math.round((Date.now() - Date.parse(iso)) / 60_000),
  );
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (minutes < 60) return rtf.format(-minutes, "minute");
  if (minutes < 60 * 24) return rtf.format(-Math.round(minutes / 60), "hour");
  return rtf.format(-Math.round(minutes / 1440), "day");
}

/**
 * The subscription allowance of each account: one bar per window. It belongs to the account, so the
 * agents that run on it say "included in the plan" and this says how much of the plan is gone.
 * No reading is never 0 %: the server's own sentence is shown instead.
 *
 * `shownAccountIds` leaves out the accounts whose own row in "Por conta" already carries the same
 * bar: the same allowance must not be said twice, and the row is the place the person acts on.
 */
export function PlanQuotaCards({
  envelope,
  locale,
  shownAccountIds,
}: {
  envelope: UsageEnvelope;
  locale: string;
  /** Accounts already drawn with their quota in the usage list. */
  shownAccountIds?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const quotas = planQuotas(envelope).filter(
    (quota) => !quota.accountId || !shownAccountIds?.has(quota.accountId),
  );
  if (quotas.length === 0) return null;
  return (
    <PageSection title={t("Plan quota")}>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {quotas.map((quota) => (
          <QuotaCard
            key={`${quota.provider}-${quota.account ?? ""}`}
            locale={locale}
            quota={quota}
          />
        ))}
      </div>
    </PageSection>
  );
}

const PROVIDER_NAME: Record<string, string> = {
  chatgpt: "ChatGPT",
  openai: "ChatGPT",
  "openai-codex": "ChatGPT",
  claude: "Claude",
  anthropic: "Claude",
};

/** The sentence for a missing quota reading: the reason said in words, never its server code. */
function quotaSentence(
  reason: string | null | undefined,
  t: TFunction,
  fallback: string,
): string {
  const key = quotaReasonKey(reason);
  if (key) return t(key);
  return reason?.trim() || t(fallback);
}

function QuotaCard({ quota, locale }: { quota: PlanQuota; locale: string }) {
  const { t } = useTranslation();
  const name = PROVIDER_NAME[quota.provider] ?? quota.provider;
  return (
    <PageCard>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-medium">
          {name}
          {quota.plan ? (
            <span className="ml-2 font-normal text-muted-foreground text-sm">
              {quota.plan}
            </span>
          ) : null}
        </h3>
        {quota.fetchedAt ? (
          <span className="text-muted-foreground text-xs">
            {t("updated {{when}}", { when: ago(quota.fetchedAt, locale) })}
          </span>
        ) : null}
      </div>
      {quota.account ? (
        <p className="text-muted-foreground text-xs">{quota.account}</p>
      ) : null}
      {quota.windows.length === 0 ||
      quota.windows.every((window) => window.usedPercent === null) ? (
        <p className="mt-3 text-muted-foreground text-sm">
          {quotaSentence(
            quota.unavailableReason,
            t,
            "Quota not available for this account.",
          )}
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-3">
          {quota.windows.map((window) => {
            const label = t(WINDOW_LABEL[window.key]);
            const left = remainingPercent(window);
            if (left === null)
              return (
                <li className="text-muted-foreground text-sm" key={window.key}>
                  {label} ·{" "}
                  {quotaSentence(quota.unavailableReason, t, "not available")}
                </li>
              );
            const percent = Math.min(100, Math.round(left));
            const state =
              percent <= 0 ? "full" : percent < 25 ? "near" : "quiet";
            const back = untilReset(window.resetAt);
            return (
              <li data-state={state} key={`${window.key}-${window.scope}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                  <span>{label}</span>
                  <span
                    className={cn(
                      "text-muted-foreground tabular-nums",
                      state === "full" && "font-medium text-destructive",
                      state === "near" && "text-amber-800 dark:text-amber-300",
                    )}
                  >
                    {t("{{percent}}% left", { percent })}
                    {back
                      ? ` · ${t("renews in {{time}}", { time: back })}`
                      : ""}
                  </span>
                </div>
                <div
                  aria-label={label}
                  aria-valuemax={100}
                  aria-valuemin={0}
                  aria-valuenow={percent}
                  className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                >
                  <div
                    className={cn(
                      "h-full rounded-full",
                      state === "full"
                        ? "bg-destructive"
                        : state === "near"
                          ? "bg-amber-500"
                          : "bg-(--brand-accent)",
                    )}
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </PageCard>
  );
}
