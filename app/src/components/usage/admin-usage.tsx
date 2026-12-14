import { IconChartBar, IconCoin } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { SettingsPage } from "@/components/settings/settings-page";
import { Badge } from "@/components/ui/badge";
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
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { accountsQueryOptions } from "@/lib/accounts/queries";
import { ClientError } from "@/lib/client";
import { orderAndFilterPriceRows } from "@/lib/usage/prices-order";
import {
  formatBrl,
  formatCount,
  formatDay,
  formatRate,
  formatTokens,
  formatUsd,
  oneOrMany,
} from "@/lib/usage/format";
import {
  type AgentUsage,
  budgetState,
  byAgent,
  costKind,
  limitAsTyped,
  type UnpricedModel,
  type UsageEnvelope,
} from "@/lib/usage/model";
import {
  adminUsageQueryOptions,
  setBudgetMutationOptions,
  setFxMutationOptions,
  setPriceMutationOptions,
  usagePricesQueryOptions,
} from "@/lib/usage/queries";
import { cn } from "@/lib/utils";
import { MonthSelect } from "./month-select";
import { AccountUsageSection, modelsLine } from "./my-usage";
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

/** Admin › Usage and costs. Usage by agent and person, the price of each model, the day's rate, and each agent's monthly limit. */
export function AdminUsagePage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [month, setMonth] = useState<string | undefined>();
  const [tab, setTab] = useState<"usage" | "prices">("usage");
  const [fxOpen, setFxOpen] = useState(false);
  const usage = useQuery(adminUsageQueryOptions(month));
  const data = usage.data;
  const locale = i18n.language;
  return (
    <SettingsPage
      action={
        data ? (
          <div className="flex items-center gap-2">
            <MonthSelect
              month={data.month}
              months={data.months}
              onChange={setMonth}
            />
            <Button onClick={() => setFxOpen(true)} size="sm" variant="outline">
              {data.fx
                ? t("Exchange rate: {{rate}}", {
                    rate: formatBrl(data.fx.brlPerUsdE4 * 100, locale),
                  })
                : t("Add exchange rate")}
            </Button>
          </div>
        ) : undefined
      }
      description={t(
        "What each agent and each person spent, the price of each model, and each agent's monthly limit.",
      )}
      title={t("Company usage and costs")}
    >
      {usage.isPending ? null : usage.error || !data ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {t("Couldn't load usage.")}
        </p>
      ) : (
        <>
          <Tabs
            className="mt-6"
            onValueChange={(value) => setTab(value as "usage" | "prices")}
            value={tab}
          >
            <TabsList variant="line">
              <TabsTrigger value="usage">{t("Usage")}</TabsTrigger>
              <TabsTrigger value="prices">{t("Prices")}</TabsTrigger>
            </TabsList>
            <TabsContent value="usage">
              <UsageTab
                data={data}
                locale={locale}
                onAgents={() => void navigate({ to: "/bots" })}
                onFx={() => setFxOpen(true)}
                onPrices={() => setTab("prices")}
              />
            </TabsContent>
            <TabsContent value="prices">
              <PricesTab data={data} locale={locale} />
            </TabsContent>
          </Tabs>
          <FxDialog
            current={data.fx?.brlPerUsdE4 ?? null}
            onOpenChange={setFxOpen}
            open={fxOpen}
          />
        </>
      )}
    </SettingsPage>
  );
}

export function UsageTab({
  data,
  locale,
  onAgents,
  onFx,
  onPrices,
}: {
  data: UsageEnvelope;
  locale: string;
  /** Opens the list of agents, where a limit starts. */
  onAgents: () => void;
  onFx: () => void;
  onPrices: () => void;
}) {
  const { t } = useTranslation();
  const [limitFor, setLimitFor] = useState<AgentUsage | null>(null);
  const agents = byAgent(data.rows, data.budgets, data.agents ?? []);
  const accountsWithQuota = new Set(
    (data.accounts ?? []).flatMap((account) => {
      const id = account.quota?.accountId ?? account.accountId;
      return id ? [id] : [];
    }),
  );
  const empty = agents.length === 0;
  const fx = data.fx;
  const unpricedCalls = (data.unpriced ?? []).reduce(
    (sum, model) => sum + model.calls,
    0,
  );
  const top = agents.filter((agent) => agent.costMicroUsd > 0).slice(0, 10);
  const biggest = top[0]?.costMicroUsd ?? 1;
  return (
    <div className="mt-6 flex flex-col gap-4">
      {/*
       * NO WARNING FOR A MISSING EXCHANGE RATE. Dollars are a finished state, not a fault: the rate
       * is an option an administrator may set, and nobody is charged for leaving it unset. The note
       * that sent every reader off to configure one has gone; the figures read in dollars.
       */}
      {empty ? (
        <EmptySteps
          fx={fx !== null}
          onAgents={onAgents}
          onFx={onFx}
          onPrices={onPrices}
        />
      ) : (
        <>
          <StatGroup title={t("This month")}>
            <Stat
              label={t("Spent this month")}
              note={
                <>
                  {`${formatUsd(data.totals.costMicroUsd, locale)} · ${t(
                    "{{calls}} calls",
                    {
                      count: data.totals.calls,
                      calls: formatCount(data.totals.calls, locale),
                      defaultValue: oneOrMany(
                        data.totals.calls,
                        "{{calls}} call",
                        "{{calls}} calls",
                      ),
                    },
                  )}`}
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
              label={t("Tokens")}
              note={t("input and output")}
              value={formatTokens(
                data.totals.inputTokens + data.totals.outputTokens,
                locale,
              )}
            />
            <Stat
              label={t("No price")}
              note={
                unpricedCalls > 0 ? (
                  <>
                    {t("calls")} ·{" "}
                    <button
                      className="text-(--brand-accent) underline-offset-2 hover:underline"
                      onClick={onPrices}
                      type="button"
                    >
                      {t("set prices")}
                    </button>
                  </>
                ) : (
                  t("every model has a price")
                )
              }
              value={formatCount(unpricedCalls, locale)}
            />
          </StatGroup>
          {fx ? (
            <p className="text-muted-foreground text-xs">
              {fxNote(data, locale, t)}
            </p>
          ) : null}
          {data.accounts && data.accounts.length > 0 ? (
            <AccountUsageSection
              accounts={data.accounts}
              fx={fx}
              locale={locale}
            />
          ) : null}
          {top.length > 0 ? (
            <PageSection title={t("Biggest spenders")}>
              <ul className="mt-4 flex flex-col gap-2.5 rounded-lg border border-border bg-card p-4 dark:border-transparent">
                {top.map((agent) => (
                  <li
                    className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[minmax(0,12rem)_1fr_6rem]"
                    key={agent.agentId}
                  >
                    <span className="truncate">{agent.agentName}</span>
                    <span
                      aria-hidden="true"
                      className="h-2 overflow-hidden rounded-full bg-muted"
                    >
                      <span
                        className="block h-full rounded-full bg-(--brand-accent)"
                        style={{
                          width: `${Math.max(2, (agent.costMicroUsd / biggest) * 100)}%`,
                        }}
                      />
                    </span>
                    <span className="text-right tabular-nums">
                      {fx
                        ? formatBrl(agent.costBrlMicro, locale)
                        : formatUsd(agent.costMicroUsd, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </PageSection>
          ) : null}
          <PageSection
            action={
              <span className="text-muted-foreground text-sm tabular-nums">
                {agents.length}
              </span>
            }
            title={t("By agent")}
          >
            <div className="mt-4 hidden overflow-hidden rounded-lg border border-border bg-card md:block dark:border-transparent [&_td]:align-middle">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Agent")}</TableHead>
                    <TableHead>{t("Person")}</TableHead>
                    <TableHead>{t("Model · origin")}</TableHead>
                    <TableHead className="text-right">
                      {t("Usage this month")}
                    </TableHead>
                    <TableHead className="text-right">{t("Spent")}</TableHead>
                    <TableHead>{t("Monthly limit")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {agents.map((agent) => (
                    <TableRow key={agent.agentId}>
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <AgentFace agent={agent} />
                          <span className="font-medium">{agent.agentName}</span>
                        </div>
                      </TableCell>
                      <TableCell>{agent.userName ?? "—"}</TableCell>
                      <TableCell className="max-w-[14rem] truncate">
                        {modelsLine(agent, t)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {t("{{calls}} calls", {
                          count: agent.calls,
                          calls: formatCount(agent.calls, locale),
                          defaultValue: oneOrMany(
                            agent.calls,
                            "{{calls}} call",
                            "{{calls}} calls",
                          ),
                        })}
                        <br />
                        <span className="text-muted-foreground text-xs">
                          {t("{{tokens}} tokens", {
                            count: agent.tokens + agent.planTokens,
                            tokens: formatTokens(
                              agent.tokens + agent.planTokens,
                              locale,
                            ),
                            defaultValue: oneOrMany(
                              agent.tokens + agent.planTokens,
                              "{{tokens}} token",
                              "{{tokens}} tokens",
                            ),
                          })}
                        </span>
                      </TableCell>
                      <TableCell>
                        <CostCell agent={agent} fx={fx} locale={locale} />
                      </TableCell>
                      <TableCell className="min-w-[13rem]">
                        <LimitCell
                          agent={agent}
                          fx={fx}
                          locale={locale}
                          onEdit={() => setLimitFor(agent)}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <ul className="flex flex-col gap-3 md:hidden">
              {agents.map((agent) => (
                <li
                  className="flex flex-col gap-3 rounded-2xl border bg-card p-4"
                  key={agent.agentId}
                >
                  <div className="flex items-center gap-3">
                    <AgentFace agent={agent} />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{agent.agentName}</p>
                      <p className="truncate text-muted-foreground text-xs">
                        {agent.userName ?? ""}
                      </p>
                    </div>
                    <CostCell agent={agent} fx={fx} locale={locale} />
                  </div>
                  <LimitCell
                    agent={agent}
                    fx={fx}
                    locale={locale}
                    onEdit={() => setLimitFor(agent)}
                  />
                </li>
              ))}
            </ul>
          </PageSection>
        </>
      )}
      <PlanQuotaCards
        envelope={data}
        locale={locale}
        shownAccountIds={accountsWithQuota}
      />
      <LimitDialog
        agent={limitFor}
        fx={fx}
        locale={locale}
        onClose={() => setLimitFor(null)}
      />
    </div>
  );
}

function LimitCell({
  agent,
  fx,
  locale,
  onEdit,
}: {
  agent: AgentUsage;
  fx: UsageEnvelope["fx"];
  locale: string;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  if (costKind(agent) === "plan")
    return (
      <span className="text-muted-foreground text-xs">
        {t("Doesn't count toward the limit")}
      </span>
    );
  const state = budgetState(agent.budget, agent.spentMicroUsd).state;
  return (
    <div className="flex flex-col gap-1.5">
      {state === "off" ? null : (
        <LimitBar agent={agent} fx={fx} locale={locale} />
      )}
      <button
        className="w-fit text-(--brand-accent) text-xs underline-offset-2 hover:underline"
        onClick={onEdit}
        type="button"
      >
        {state === "off" ? t("Set limit") : t("Change limit")}
      </button>
    </div>
  );
}

/** Nothing recorded yet: three steps, so the first call lands on a screen that is ready for it. */
export function EmptySteps({
  fx,
  onAgents,
  onFx,
  onPrices,
}: {
  fx: boolean;
  onAgents: () => void;
  onFx: () => void;
  onPrices: () => void;
}) {
  const { t } = useTranslation();
  const steps = [
    {
      title: t("Add the exchange rate"),
      text: t(
        "What US$ 1 is worth today. You can change it whenever you like.",
      ),
      label: t("Add exchange rate"),
      onClick: onFx,
      done: fx,
    },
    {
      title: t("Set the prices"),
      text: t("What each model charges per million tokens."),
      label: t("See prices"),
      onClick: onPrices,
      done: false,
    },
    {
      title: t("Set a limit"),
      text: t("When an agent reaches it, it stops and says so."),
      label: t("See agents"),
      onClick: onAgents,
      done: false,
    },
  ];
  return (
    <>
      <div className="grid gap-3 md:grid-cols-3">
        {steps.map((step, index) => (
          <div className="rounded-2xl border bg-card p-4" key={step.title}>
            <span className="mb-2.5 grid size-6 place-items-center rounded-full bg-(--brand-accent)/15 font-semibold text-(--brand-accent) text-xs">
              {index + 1}
            </span>
            <p className="font-medium">{step.title}</p>
            <p className="mt-0.5 mb-3 text-muted-foreground text-sm">
              {step.text}
            </p>
            {step.done ? (
              <Badge tone="positive">{t("Done")}</Badge>
            ) : (
              <Button onClick={step.onClick} size="sm" variant="outline">
                {step.label}
              </Button>
            )}
          </div>
        ))}
      </div>
      <PageEmpty icon={IconChartBar} title={t("No calls recorded this month.")}>
        {t("When agents work, usage shows up here, by agent and by person.")}
      </PageEmpty>
    </>
  );
}

export function PricesTab({
  data,
  locale,
}: {
  data: UsageEnvelope;
  locale: string;
}) {
  const { t } = useTranslation();
  const prices = useQuery(usagePricesQueryOptions());
  const companyAccounts = useQuery(accountsQueryOptions("company"));
  const personalAccounts = useQuery(accountsQueryOptions("me"));
  const [editing, setEditing] = useState<{
    provider: string;
    model: string;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);
  const unpriced = data.unpriced ?? [];
  const known = new Set(
    (prices.data ?? []).map((price) => `${price.provider}\u0000${price.model}`),
  );
  const missing = unpriced.filter(
    (model) => !known.has(`${model.provider}\u0000${model.model}`),
  );
  // The models used without a price come first: they are the ones that need something done.
  const all = [
    ...missing.map((model) => ({
      provider: model.provider,
      model: model.model,
      input: 0,
      output: 0,
      cache: null as number | null,
      source: "",
      priced: false,
    })),
    ...(prices.data ?? []).map((price) => ({
      provider: price.provider,
      model: price.model,
      input: price.inputMicroUsdPerMillion,
      output: price.outputMicroUsdPerMillion,
      cache: price.cacheReadMicroUsdPerMillion,
      source: price.source,
      priced: true,
    })),
  ];
  // The table lists every model the price catalogue knows, thousands of them: search narrows it
  // and only a page is drawn at a time.
  const connectedProviders = new Set<string>([
    ...(data.accounts ?? []).map((account) => account.provider),
    ...(companyAccounts.data?.accounts ?? []).map(
      (account) => account.provider,
    ),
    ...(personalAccounts.data?.accounts ?? []).map(
      (account) => account.provider,
    ),
  ]);
  const rows = orderAndFilterPriceRows(all, {
    connectedProviders,
    search,
  });
  const visible = rows.slice(0, shown);
  return (
    <div className="mt-6 flex flex-col gap-4">
      {missing.length > 0 ? (
        <UsageNotice
          action={
            <Button
              onClick={() =>
                setEditing({
                  provider: missing[0]?.provider ?? "",
                  model: missing[0]?.model ?? "",
                })
              }
              size="sm"
            >
              {t("Set price")}
            </Button>
          }
          tone="warn"
        >
          {t(
            "Models used without a price: {{models}}. Their calls show as “unknown price” until you set one.",
            { models: missing.length },
          )}
        </UsageNotice>
      ) : null}
      <p className="text-muted-foreground text-sm">
        {t(
          "Prices per million tokens, in dollars. Costs in reais use the exchange rate of the day of each call.",
        )}
      </p>
      {all.length === 0 ? (
        <PageEmpty icon={IconCoin} title={t("No prices yet.")}>
          {t("Prices appear here once a model is used or you add one.")}
        </PageEmpty>
      ) : (
        <>
          <Input
            aria-label={t("Search models")}
            onChange={(event) => {
              setSearch(event.target.value);
              setShown(PAGE);
            }}
            placeholder={t("Search models")}
            type="search"
            value={search}
          />
          {rows.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground text-sm">
              {t("No model matches “{{search}}”.", { search: search.trim() })}
            </p>
          ) : (
            <>
              <div className="hidden overflow-hidden rounded-2xl border bg-card md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Model")}</TableHead>
                      <TableHead className="text-right">{t("Input")}</TableHead>
                      <TableHead className="text-right">
                        {t("Output")}
                      </TableHead>
                      <TableHead className="text-right">
                        {t("Cache (read)")}
                      </TableHead>
                      <TableHead>{t("Source")}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((row) => (
                      <TableRow key={`${row.provider}-${row.model}`}>
                        <TableCell>
                          <span className="font-medium">{row.model}</span>
                          <span className="block text-muted-foreground text-xs">
                            {row.provider}
                          </span>
                        </TableCell>
                        {row.priced ? (
                          <>
                            <TableCell className="text-right tabular-nums">
                              {formatUsd(row.input, locale)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatUsd(row.output, locale)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.cache === null
                                ? "—"
                                : formatUsd(row.cache, locale)}
                            </TableCell>
                            <TableCell>{row.source}</TableCell>
                          </>
                        ) : (
                          <>
                            <TableCell className="text-right" colSpan={2}>
                              <Badge tone="caution">{t("No price")}</Badge>
                            </TableCell>
                            <TableCell />
                            <TableCell />
                          </>
                        )}
                        <TableCell className="text-right">
                          <PriceAction
                            onClick={() =>
                              setEditing({
                                provider: row.provider,
                                model: row.model,
                              })
                            }
                            priced={row.priced}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="flex flex-col gap-3 md:hidden">
                {visible.map((row) => (
                  <li
                    className="flex flex-col gap-2 rounded-2xl border bg-card p-4"
                    key={`${row.provider}-${row.model}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words font-medium">{row.model}</p>
                        <p className="text-muted-foreground text-xs">
                          {row.provider}
                        </p>
                      </div>
                      <PriceAction
                        onClick={() =>
                          setEditing({
                            provider: row.provider,
                            model: row.model,
                          })
                        }
                        priced={row.priced}
                      />
                    </div>
                    {row.priced ? (
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm tabular-nums">
                        <dt className="text-muted-foreground">{t("Input")}</dt>
                        <dd className="text-right">
                          {formatUsd(row.input, locale)}
                        </dd>
                        <dt className="text-muted-foreground">{t("Output")}</dt>
                        <dd className="text-right">
                          {formatUsd(row.output, locale)}
                        </dd>
                        {row.cache === null ? null : (
                          <>
                            <dt className="text-muted-foreground">
                              {t("Cache (read)")}
                            </dt>
                            <dd className="text-right">
                              {formatUsd(row.cache, locale)}
                            </dd>
                          </>
                        )}
                      </dl>
                    ) : (
                      <span>
                        <Badge tone="caution">{t("No price")}</Badge>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <div className="flex flex-col items-center gap-2 py-2 text-muted-foreground text-sm">
                <span>
                  {t("{{shown}} of {{total}} models", {
                    shown: Math.min(shown, rows.length),
                    total: rows.length,
                  })}
                </span>
                {shown < rows.length ? (
                  <Button
                    onClick={() => setShown((count) => count + PAGE)}
                    variant="outline"
                  >
                    {t("Show more")}
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </>
      )}
      <PriceDialog
        editing={editing}
        missing={missing}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

/** How many models a page of prices draws: the catalogue has thousands. */
const PAGE = 50;

function PriceAction({
  priced,
  onClick,
}: {
  priced: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      className="shrink-0 text-(--brand-accent) text-sm underline-offset-2 hover:underline"
      onClick={onClick}
      type="button"
    >
      {priced ? t("Edit") : t("Set price")}
    </button>
  );
}

function perMillion(text: string): number | undefined {
  const value = Number(text.replace(",", "."));
  return text.trim() !== "" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** A stored amount in the field: two decimals, or the exact micros below a cent. */
function limitInput(micro: number | null | undefined): string {
  if (micro === null || micro === undefined) return "";
  const text =
    micro % 10_000 === 0
      ? (micro / 1_000_000).toFixed(2)
      : (micro / 1_000_000).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return text.replace(".", ",");
}

function PriceDialog({
  editing,
  missing,
  onClose,
}: {
  editing: { provider: string; model: string } | null;
  missing: UnpricedModel[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const save = useMutation(setPriceMutationOptions(queryClient));
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [cacheRead, setCacheRead] = useState("");
  const [cacheWrite, setCacheWrite] = useState("");
  const key = editing ? `${editing.provider}/${editing.model}` : "";
  // A new model starts empty; the form is not kept across models.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the model changes
  useEffect(() => {
    setInput("");
    setOutput("");
    setCacheRead("");
    setCacheWrite("");
    save.reset();
  }, [key]);
  const ready =
    perMillion(input) !== undefined && perMillion(output) !== undefined;
  void missing;
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={editing !== null}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("Price of {{model}}", { model: editing?.model ?? "" })}
          </DialogTitle>
          <DialogDescription>
            {t("In dollars, per million tokens.")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            className="grid gap-3"
            id="price-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!editing || !ready) return;
              save.mutate(
                {
                  provider: editing.provider,
                  model: editing.model,
                  inputPerMillionUsd: perMillion(input) as number,
                  outputPerMillionUsd: perMillion(output) as number,
                  cacheReadPerMillionUsd: perMillion(cacheRead),
                  cacheWritePerMillionUsd: perMillion(cacheWrite),
                },
                { onSuccess: onClose },
              );
            }}
          >
            {(
              [
                [t("Input"), input, setInput, true],
                [t("Output"), output, setOutput, true],
                [t("Cache (read)"), cacheRead, setCacheRead, false],
                [t("Cache (write)"), cacheWrite, setCacheWrite, false],
              ] as const
            ).map(([label, value, set, required]) => (
              <div className="grid gap-1 text-sm" key={label}>
                <span className="text-muted-foreground">
                  {label}
                  {required ? "" : ` (${t("optional")})`}
                </span>
                <Input
                  aria-label={label}
                  inputMode="decimal"
                  onChange={(event) => set(event.target.value)}
                  value={value}
                />
              </div>
            ))}
            {save.error ? (
              <p className="text-destructive text-sm" role="alert">
                {save.error.message}
              </p>
            ) : null}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            {t("Cancel")}
          </Button>
          <Button
            disabled={!ready || save.isPending}
            form="price-form"
            type="submit"
          >
            {save.isPending ? t("Saving…") : t("Save price")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One agent's monthly limit, typed in the currency the administrator thinks in. */
function LimitDialog({
  agent,
  fx,
  locale,
  onClose,
}: {
  agent: AgentUsage | null;
  fx: UsageEnvelope["fx"];
  locale: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const save = useMutation(setBudgetMutationOptions(queryClient));
  const field = useId();
  const runField = useId();
  const runErrorId = `${runField}-error`;
  const monthErrorId = `${field}-error`;
  const [enabled, setEnabled] = useState(true);
  const [currency, setCurrency] = useState<"usd" | "brl">("usd");
  const [amount, setAmount] = useState("");
  const [runEnabled, setRunEnabled] = useState(false);
  const [runAmount, setRunAmount] = useState("");
  const id = agent?.agentId ?? "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: start from the agent's current limit
  useEffect(() => {
    if (!agent) return;
    const typed = agent.budget ? limitAsTyped(agent.budget) : null;
    setEnabled(
      agent.budget?.monthlyLimitMicroUsd !== null &&
        agent.budget?.monthlyLimitMicroUsd !== undefined
        ? agent.budget.enabled
        : false,
    );
    // The limit opens in the currency it was typed in. Reais with no rate on file fall back to the
    // dollars they were converted to, which is still the figure the server enforces.
    const inReais = typed?.currency === "brl" && fx !== null;
    const micro = typed
      ? inReais || typed.currency === "usd"
        ? typed.micro
        : (agent.budget?.monthlyLimitMicroUsd ?? typed.micro)
      : null;
    setCurrency(typed ? (inReais ? "brl" : "usd") : fx ? "brl" : "usd");
    setAmount(limitInput(micro));
    setRunEnabled(agent.budget?.runLimitEnabled ?? false);
    setRunAmount(limitInput(agent.budget?.runLimitMicroUsd));
    save.reset();
  }, [id]);
  const value = perMillion(amount);
  const runValue = perMillion(runAmount);
  const monthInvalid = enabled && value === undefined;
  const monthError =
    amount.trim() === ""
      ? t("Enter a limit or turn this limit off.")
      : t("Enter an amount in dollars, or turn this limit off.");
  const runInvalid =
    runEnabled && runAmount.trim() !== "" && runValue === undefined;
  const runServerInvalid =
    save.error instanceof ClientError &&
    (save.error.body as { error?: string } | undefined)?.error ===
      "invalid_run_limit";
  const failure =
    save.error instanceof ClientError && save.error.status === 422
      ? t(
          "There is no exchange rate to convert reais. Add one first, or use dollars.",
        )
      : runServerInvalid
        ? t("Enter an amount in dollars, or turn this limit off.")
        : save.error?.message;
  const equivalent =
    value !== undefined && fx
      ? currency === "brl"
        ? formatUsd((value / (fx.brlPerUsdE4 / 10_000)) * 1_000_000, locale)
        : formatBrl(value * (fx.brlPerUsdE4 / 10_000) * 1_000_000, locale)
      : null;
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={agent !== null}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("Limit of {{agent}}", { agent: agent?.agentName ?? "" })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "When this month's spending reaches the limit, the agent stops and says so.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-4">
            <div className="flex items-center justify-between gap-4 text-sm">
              {t("Limit this agent")}
              <Switch
                aria-label={t("Limit this agent")}
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-muted-foreground text-sm" htmlFor={field}>
                {t("Monthly limit")}
              </label>
              <div className="flex gap-2">
                <div className="inline-flex shrink-0 overflow-hidden rounded-lg border text-sm">
                  {(["brl", "usd"] as const).map((code) => (
                    <button
                      aria-pressed={currency === code}
                      className={cn(
                        "whitespace-nowrap px-3 disabled:opacity-40",
                        currency === code
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground",
                      )}
                      disabled={code === "brl" && !fx}
                      key={code}
                      onClick={() => setCurrency(code)}
                      type="button"
                    >
                      {code === "brl" ? "R$" : "US$"}
                    </button>
                  ))}
                </div>
                <Input
                  aria-describedby={monthInvalid ? monthErrorId : undefined}
                  aria-invalid={monthInvalid}
                  disabled={!enabled}
                  id={field}
                  inputMode="decimal"
                  onChange={(event) => setAmount(event.target.value)}
                  value={amount}
                />
              </div>
              {equivalent ? (
                <p className="text-muted-foreground text-xs">
                  {t("Equals {{amount}} at today's rate.", {
                    amount: equivalent,
                  })}
                </p>
              ) : null}
              {monthInvalid ? (
                <p
                  className="text-destructive text-sm"
                  id={monthErrorId}
                  role="alert"
                >
                  {monthError}
                </p>
              ) : null}
              {fx ? null : (
                <p className="text-muted-foreground text-xs">
                  {t("Reais need an exchange rate. Add one to use them.")}
                </p>
              )}
            </div>
            <div className="flex items-center justify-between gap-4 text-sm">
              {t("Limit one run")}
              <Switch
                aria-label={t("Limit one run")}
                checked={runEnabled}
                onCheckedChange={setRunEnabled}
              />
            </div>
            <div className="grid gap-1.5">
              <label
                className="text-muted-foreground text-sm"
                htmlFor={runField}
              >
                {t("Per-run limit (US$)")}
              </label>
              <Input
                aria-describedby={runInvalid ? runErrorId : undefined}
                aria-invalid={runInvalid}
                disabled={!runEnabled}
                id={runField}
                inputMode="decimal"
                onChange={(event) => setRunAmount(event.target.value)}
                placeholder="0,00"
                value={runAmount}
              />
              {runInvalid ? (
                <p
                  className="text-destructive text-sm"
                  id={runErrorId}
                  role="alert"
                >
                  {t("Enter an amount in dollars, or turn this limit off.")}
                </p>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {t(
                    "A run that reaches this stops before spending more. A new run starts at zero.",
                  )}
                </p>
              )}
            </div>
            {failure ? (
              <p className="text-destructive text-sm" role="alert">
                {failure}
              </p>
            ) : null}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            {t("Cancel")}
          </Button>
          <Button
            disabled={
              save.isPending ||
              monthInvalid ||
              (runEnabled && runValue === undefined) ||
              runInvalid
            }
            onClick={() =>
              agent &&
              save.mutate(
                {
                  agentId: agent.agentId,
                  enabled,
                  ...(enabled && value !== undefined
                    ? { currency, amount: value }
                    : {}),
                  runLimitEnabled: runEnabled,
                  ...(runEnabled && runValue !== undefined
                    ? { runLimitUsd: runValue }
                    : {}),
                },
                { onSuccess: onClose },
              )
            }
          >
            {save.isPending ? t("Saving…") : t("Save limit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FxDialog({
  current,
  open,
  onOpenChange,
}: {
  current: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const save = useMutation(setFxMutationOptions(queryClient));
  const [rate, setRate] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: start from today's rate each time it opens
  useEffect(() => {
    if (open) {
      setRate(current ? formatRate(current, i18n.language) : "");
      save.reset();
    }
  }, [open]);
  const value = perMillion(rate);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Exchange rate")}</DialogTitle>
          <DialogDescription>
            {t(
              "How many reais US$ 1 is worth today. Past calls keep the rate of their day.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-1.5 text-sm">
            <span className="text-muted-foreground">
              {t("Reais per US$ 1")}
            </span>
            <Input
              aria-label={t("Reais per US$ 1")}
              inputMode="decimal"
              onChange={(event) => setRate(event.target.value)}
              value={rate}
            />
          </div>
          {save.error ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {save.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} variant="outline">
            {t("Cancel")}
          </Button>
          <Button
            disabled={value === undefined || value <= 0 || save.isPending}
            onClick={() =>
              value !== undefined &&
              save.mutate(value, { onSuccess: () => onOpenChange(false) })
            }
          >
            {save.isPending ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

void formatDay;
