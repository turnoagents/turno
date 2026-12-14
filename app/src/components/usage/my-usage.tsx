import { IconChartPie } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { BrandMark } from "@/components/marks/brand-mark";
import { SettingsPage } from "@/components/settings/settings-page";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { markIdOf } from "@/lib/accounts/catalogue";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  formatBrl,
  formatCount,
  formatTokens,
  formatUsd,
  oneOrMany,
} from "@/lib/usage/format";
import {
  type AgentUsage,
  budgetState,
  byAgent,
  type UsageAccountRow,
  type UsageEnvelope,
} from "@/lib/usage/model";
import { myUsageQueryOptions } from "@/lib/usage/queries";
import {
  forecastQuotaDuration,
  formatForecastMoment,
  type QuotaForecast,
} from "@/lib/usage/quota-forecast";
import { MonthSelect } from "./month-select";
import {
  AgentFace,
  CostCell,
  fxNote,
  LimitBar,
  PlanQuotaCards,
  SpendHeadline,
  Stat,
  StatGroup,
  UnderestimateNote,
  UsageNotice,
} from "./parts";
import { PlanUsage, untilReset } from "./plan-usage";

/**
 * Settings › Usage: what the signed-in person's own agents spent this month. Never anybody else's,
 * and never a prompt, a reply or a key.
 *
 * Money is R$ with US$ under it. With no exchange rate on file it is dollars only, with an invitation
 * to the administrator; a subscription is usage and tokens, not money; a model nobody priced is
 * "unknown price", never zero.
 */
export function MyUsagePage() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [month, setMonth] = useState<string | undefined>();
  const usage = useQuery(myUsageQueryOptions(month));
  const user = useQuery(currentUserQueryOptions());
  const isAdmin = user.data?.role === "admin";
  const data = usage.data;
  return (
    <SettingsPage
      action={
        data ? (
          <div>
            <MonthSelect
              month={data.month}
              months={data.months}
              onChange={setMonth}
            />
          </div>
        ) : undefined
      }
      description={t(
        "What your agents spent this month, by account and by agent.",
      )}
      title={t("My usage")}
    >
      {usage.isPending ? null : usage.error || !data ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {t("Couldn't load your usage.")}
        </p>
      ) : (
        <MyUsageBody data={data} isAdmin={isAdmin} locale={locale} />
      )}
    </SettingsPage>
  );
}

export function MyUsageBody({
  data,
  isAdmin,
  locale,
}: {
  data: UsageEnvelope;
  isAdmin: boolean;
  locale: string;
}) {
  const { t } = useTranslation();
  const agents = byAgent(data.rows, data.budgets);
  const accounts = data.accounts ?? [];
  const accountsWithQuota = new Set(
    accounts.flatMap((account) => {
      const id = account.quota?.accountId ?? account.accountId;
      return id ? [id] : [];
    }),
  );
  const reached = agents.filter(
    (agent) =>
      budgetState(agent.budget, agent.spentMicroUsd).state === "reached",
  );
  const where = t("Admin › Usage and costs");
  if (agents.length === 0 && accounts.length === 0)
    return (
      <div>
        <PageEmpty
          icon={IconChartPie}
          title={t("Nothing spent this month yet.")}
        >
          {t(
            "When your agents work, their usage shows up here, by account and by agent.",
          )}
        </PageEmpty>
      </div>
    );
  const fx = data.fx;
  const forecast = forecastQuotaDuration(data);
  return (
    <div className="flex flex-col [&>section:first-of-type]:mt-0">
      {forecast ? (
        <QuotaForecastCard forecast={forecast} locale={locale} />
      ) : null}
      <div className="flex flex-col gap-4">
        {reached.map((agent) => (
          <UsageNotice key={agent.agentId} tone="bad">
            {isAdmin
              ? t(
                  "{{agent}} reached its monthly limit. Raise it in {{where}}.",
                  {
                    agent: agent.agentName,
                    where,
                  },
                )
              : t(
                  "{{agent}} reached its monthly limit. Ask whoever administers to raise it in {{where}}.",
                  { agent: agent.agentName, where },
                )}
          </UsageNotice>
        ))}
        {/*
         * NO WARNING FOR A MISSING EXCHANGE RATE. Dollars are a finished state here, not a failure
         * the person has to be warned about: nobody is charged for not setting a rate, and the note
         * that told every reader to go configure one was a task assigned for a choice they had
         * already made. A sum in dollars reads by itself.
         */}
      </div>
      <StatGroup title={t("This month")}>
        <Stat
          label={t("Spent this month")}
          note={
            <>
              {data.totals.costMicroUsd === 0 || !fx
                ? t("{{calls}} calls", {
                    count: data.totals.calls,
                    calls: formatCount(data.totals.calls, locale),
                    defaultValue: oneOrMany(
                      data.totals.calls,
                      "{{calls}} call",
                      "{{calls}} calls",
                    ),
                  })
                : `${formatUsd(data.totals.costMicroUsd, locale)} · ${fxNote(data, locale, t)}`}
              <UnderestimateNote calls={data.totals.unpricedCalls} />
            </>
          }
          value={
            <SpendHeadline
              agents={agents}
              fx={fx}
              locale={locale}
              totals={data.totals}
            />
          }
        />
        <Stat
          label={t("Calls")}
          note={t("{{agents}} agents", {
            count: agents.length,
            agents: formatCount(agents.length, locale),
            defaultValue: oneOrMany(
              agents.length,
              "{{agents}} agent",
              "{{agents}} agents",
            ),
          })}
          value={formatCount(data.totals.calls, locale)}
        />
        <Stat
          label={t("Tokens")}
          note={t("input and output")}
          value={formatTokens(
            data.totals.inputTokens + data.totals.outputTokens,
            locale,
          )}
        />
      </StatGroup>
      {accounts.length > 0 ? (
        <AccountUsageSection accounts={accounts} fx={fx} locale={locale} />
      ) : null}
      {agents.length > 0 ? (
        <PageSection
          action={
            <span className="text-muted-foreground text-sm tabular-nums">
              {agents.length}
            </span>
          }
          title={t("By agent")}
        >
          <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card px-4 dark:border-transparent">
            {agents.map((agent) => (
              <li
                className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3"
                key={agent.agentId}
              >
                <AgentFace agent={agent} />
                {/*
                 * On a phone the model line is not squeezed between the name and the cost: it takes
                 * the row under both, so "your key · 12 calls" is read in full (CEO 15/11, #130).
                 */}
                <div className="min-w-0 max-sm:contents">
                  <p className="font-medium max-sm:col-start-2 max-sm:row-start-1">
                    {agent.agentName}
                  </p>
                  <p className="text-muted-foreground text-xs max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 sm:truncate">
                    {modelsLine(agent, t)}
                    {" · "}
                    {t("{{calls}} calls", {
                      count: agent.calls,
                      calls: formatCount(agent.calls, locale),
                      defaultValue: oneOrMany(
                        agent.calls,
                        "{{calls}} call",
                        "{{calls}} calls",
                      ),
                    })}
                  </p>
                </div>
                <div className="max-sm:col-start-3 max-sm:row-start-1">
                  <CostCell agent={agent} fx={fx} locale={locale} />
                </div>
                <div className="col-span-full col-start-2 empty:hidden">
                  <LimitBar agent={agent} fx={fx} locale={locale} />
                </div>
              </li>
            ))}
          </ul>
        </PageSection>
      ) : null}
      <PlanQuotaCards
        envelope={data}
        locale={locale}
        shownAccountIds={accountsWithQuota}
      />
    </div>
  );
}

/** The product names the person knows; a provider we do not know keeps the server's id. */
const ACCOUNT_PROVIDER_NAME: Record<string, string> = {
  "openai-codex": "ChatGPT",
  "openai-api": "OpenAI API",
  "openai.responses": "ChatGPT",
  openai: "ChatGPT",
  anthropic: "Claude",
  "xai-oauth": "xAI",
  xai: "xAI",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  "opencode-go": "OpenCode Go",
  gemini: "Gemini",
};

const accountProviderName = (provider: string) =>
  ACCOUNT_PROVIDER_NAME[provider] ?? provider;

/** The mark for a usage provider; `openai-codex` and `openai.responses` are both OpenAI. */
export function usageProviderMark(provider: string): string | null {
  const vendor = provider.startsWith("openai")
    ? "openai"
    : provider.startsWith("anthropic")
      ? "anthropic"
      : provider.startsWith("xai")
        ? "xai"
        : provider === "gemini" || provider.startsWith("google")
          ? "gemini"
          : provider;
  return markIdOf(vendor);
}

/** What a card's account is called when the server has no label of its own. */
function accountName(account: UsageAccountRow, t: TFunction): string {
  if (account.label) return account.label;
  if (account.kind === "subscription") return t("Plan account");
  if (account.source === "company_key") return t("Company key");
  if (account.source === "person_key") return t("Your key");
  return t("Unknown account");
}

function accountTokenCount(account: UsageAccountRow): number {
  return (
    account.inputTokens +
    account.outputTokens +
    account.cacheReadTokens +
    account.cacheWriteTokens
  );
}

function AccountCost({
  account,
  fx,
  locale,
}: {
  account: UsageAccountRow;
  fx: UsageEnvelope["fx"];
  locale: string;
}) {
  const { t } = useTranslation();
  const total = accountTokenCount(account);
  const tokens = t("{{tokens}} tokens", {
    count: total,
    tokens: formatTokens(total, locale),
    defaultValue: oneOrMany(total, "{{tokens}} token", "{{tokens}} tokens"),
  });
  if (account.plan)
    return (
      <div className="flex flex-col items-end text-right">
        <span className="font-medium">{t("Included in the plan")}</span>
        <span className="text-muted-foreground text-xs">{tokens}</span>
      </div>
    );
  if (!account.priced)
    return (
      <div className="flex flex-col items-end gap-1 text-right">
        <Badge tone="caution">{t("Unknown price")}</Badge>
        <span className="text-muted-foreground text-xs">{tokens}</span>
      </div>
    );
  return (
    <div className="flex flex-col items-end text-right">
      {fx ? (
        <>
          <span className="font-semibold tabular-nums">
            {formatBrl(account.costBrlMicro ?? 0, locale)}
          </span>
          <span className="text-muted-foreground text-xs tabular-nums">
            {formatUsd(account.costMicroUsd ?? 0, locale)} · {tokens}
          </span>
        </>
      ) : (
        <>
          <span className="font-semibold tabular-nums">
            {formatUsd(account.costMicroUsd ?? 0, locale)}
          </span>
          <span className="text-muted-foreground text-xs">{tokens}</span>
        </>
      )}
      {account.unpricedCalls > 0 ? (
        <span className="mt-1">
          <Badge tone="caution">
            {t("{{calls}} calls without a price", {
              count: account.unpricedCalls,
              calls: formatCount(account.unpricedCalls, locale),
              defaultValue: oneOrMany(
                account.unpricedCalls,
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

/**
 * "Meu uso" by account: the provider's own mark, the account's name, the calls and tokens, and
 * either the money or "included in the plan", with the plan's quota bar when the server read it.
 *
 * THE ROW NAMES THE ACCOUNT, NOT THE AGENT: two agents can share one plan, and the person needs to
 * know which account paid before deciding to add another. The same component serves the admin's
 * company usage, where the server sends only the company's accounts.
 */
export function AccountUsageSection({
  accounts,
  fx,
  locale,
}: {
  accounts: UsageAccountRow[];
  fx: UsageEnvelope["fx"];
  locale: string;
}) {
  const { t } = useTranslation();
  return (
    <PageSection
      action={
        <span className="text-muted-foreground text-sm tabular-nums">
          {accounts.length}
        </span>
      }
      title={t("By account")}
    >
      <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card px-4 dark:border-transparent">
        {accounts.map((account) => {
          const provider = accountProviderName(account.provider);
          return (
            <li
              className="grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3"
              data-testid="usage-account-row"
              key={`${account.accountId ?? account.source}:${account.provider}`}
            >
              <BrandMark
                className="size-6"
                id={usageProviderMark(account.provider)}
                name={provider}
              />
              <div className="min-w-0 max-sm:contents">
                <p className="font-medium max-sm:col-start-2 max-sm:row-start-1">
                  {accountName(account, t)}
                </p>
                <p className="text-muted-foreground text-xs max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2">
                  {provider}
                  {" · "}
                  {t("{{calls}} calls", {
                    count: account.calls,
                    calls: formatCount(account.calls, locale),
                    defaultValue: oneOrMany(
                      account.calls,
                      "{{calls}} call",
                      "{{calls}} calls",
                    ),
                  })}
                  {" · "}
                  {t("{{input}} in · {{output}} out", {
                    input: formatTokens(account.inputTokens, locale),
                    output: formatTokens(account.outputTokens, locale),
                  })}
                </p>
              </div>
              <div className="max-sm:col-start-3 max-sm:row-start-1">
                <AccountCost account={account} fx={fx} locale={locale} />
              </div>
              {account.quota ? (
                <div className="col-span-full pl-10">
                  <PlanUsage
                    empty={t("No usage data for this account")}
                    layout="stacked"
                    markId={usageProviderMark(account.provider)}
                    name={provider}
                    showProvider={false}
                    windows={account.quota.windows}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </PageSection>
  );
}

/** Top-of-page verdict card answering whether the current quota will last until renewal (#823). */
function QuotaForecastCard({
  forecast,
  locale,
}: {
  forecast: QuotaForecast;
  locale: string;
}) {
  const { t } = useTranslation();

  if (forecast.status === "short") {
    const renewal = untilReset(forecast.resetAt);
    const when = formatForecastMoment(forecast.projectedHitAt, locale);
    return (
      <div
        className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm"
        data-testid="quota-forecast-card"
        data-verdict="short"
        role="status"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="caution">{t("Runs out before renewal")}</Badge>
            <span className="font-medium">{forecast.accountLabel}</span>
          </div>
          <p className="text-muted-foreground text-xs">
            {forecast.exhausted
              ? renewal
                ? t("This account is out of quota. Renews in {{time}}.", {
                    time: renewal,
                  })
                : t("This account is out of quota.")
              : renewal
                ? t(
                    "At this pace it will run out around {{when}}, before renewing in {{time}}.",
                    { when, time: renewal },
                  )
                : t("At this pace it will run out around {{when}}.", { when })}
          </p>
        </div>
        <a
          className={buttonVariants({ size: "sm", variant: "secondary" })}
          href="/settings/ai?tab=contas&add=1"
        >
          {t("Connect another account")}
        </a>
      </div>
    );
  }

  if (forecast.status === "ok") {
    const renewal = untilReset(forecast.resetAt);
    return (
      <div
        className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm"
        data-testid="quota-forecast-card"
        data-verdict="ok"
        role="status"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{t("On track")}</Badge>
            <span className="font-medium">{forecast.accountLabel}</span>
          </div>
          <p className="text-muted-foreground text-xs">
            {renewal
              ? t("At this pace your quota lasts until renewal in {{time}}.", {
                  time: renewal,
                })
              : t("At this pace your quota lasts until renewal.")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="mb-6 rounded-lg border border-border bg-card px-4 py-3 text-sm"
      data-testid="quota-forecast-card"
      data-verdict={forecast.status}
      role="status"
    >
      <p className="text-muted-foreground text-xs">
        {forecast.status === "no_reset"
          ? t(
              "The provider did not inform when {{account}} renews, so we cannot project how long it will last.",
              { account: forecast.accountLabel },
            )
          : t(
              "Not enough usage history for {{account}} yet to project how long it will last.",
              { account: forecast.accountLabel },
            )}
      </p>
    </div>
  );
}

/** "GPT-5.6 Terra · your key": which model, and whose key paid for it. */
export function modelsLine(agent: AgentUsage, t: TFunction): string {
  const first = agent.models[0];
  if (!first) return "";
  const whose =
    first.source === "person_key"
      ? t("your key")
      : first.source === "company_key"
        ? t("company AI")
        : first.source === "hermes_plan"
          ? t("subscription")
          : "";
  const extra = agent.models.length > 1 ? ` +${agent.models.length - 1}` : "";
  return [first.model + extra, whose].filter(Boolean).join(" · ");
}
