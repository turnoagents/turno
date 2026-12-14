import {
  IconArrowDown,
  IconArrowsShuffle,
  IconArrowUp,
  IconInfoCircle,
  IconPencil,
  IconRefresh,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/gallery/frame";
import {
  SettingsEmpty,
  SettingsError,
  SettingsLoading,
} from "@/components/settings/settings-template";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  PlanUsage,
  remainingPercent,
  untilReset,
} from "@/components/usage/plan-usage";
import {
  QUOTA_PROVIDERS,
  quotaRefetchInterval,
} from "@/components/usage/quota-rings";
import { useNow } from "@/hooks/use-now";
import {
  type AccountProvider,
  accountIdentity,
  accountMarkId,
  accountName,
  accountNeedsReconnect,
  accountStateAt,
  brandName,
  groupByVendor,
  type ModelAccount,
  markIdOf,
  type Pool,
  STRATEGIES,
  type Strategy,
} from "@/lib/accounts/catalogue";
import {
  reasonNeedsReconnect,
  reasonText,
} from "@/lib/accounts/claude-reasons";
import { accountPause, pauseInstant } from "@/lib/accounts/pause";
import {
  accountKeys,
  accountProvidersQueryOptions,
  accountsQueryOptions,
  moveAccount,
  removeAccount,
  renameAccount,
  type Scope,
  setStrategy,
} from "@/lib/accounts/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { tryClient } from "@/lib/client";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { modelCatalogueQueryOptions, modelKeys } from "@/lib/models/queries";
import { setupChecklistQueryOptions } from "@/lib/setup/queries";
import { type PlanQuota, planQuotas } from "@/lib/usage/model";
import { myUsageQueryOptions } from "@/lib/usage/queries";
import { cn } from "@/lib/utils";
import { AccountListRow, AccountStateBadge } from "./account-row";
import { AddFlow } from "./add-flow";
import { ProviderPicker } from "./provider-picker";

/**
 * The accounts a person's agents use, by provider, each provider's accounts in a queue.
 *
 * Settings › AI shows the person's own (`scope="me"`); Admin › Providers shows the company's
 * (`scope="company"`). The same screen, because it is the same idea: the first account works until
 * it stops, and the next takes over. A key is never shown here, only the name its owner gave it.
 */
/** The five shapes the accounts list can take, in the order a person meets them. */
export type AccountsPanelState =
  | "loading"
  | "permission"
  | "error"
  | "empty"
  | "ready";

export function AccountsPanel({
  add,
  addOnPage = false,
  adding: addingProp,
  onAddingChange,
  onStateChange,
  scope,
}: {
  /**
   * The phone's "+ Add account", drawn under the card as the design puts it. The page keeps the
   * same press on the section's title row for the desktop; this one is its phone twin.
   */
  add?: ReactNode;
  /**
   * The page already draws the press on its section title. The empty state then drops its own, so
   * a page with no accounts is not offered the same button twice.
   */
  addOnPage?: boolean;
  /**
   * When the page owns the Add account button (in its header or its section's title, where every
   * page keeps its primary action), it holds the sheet's state and passes it here.
   */
  adding?: boolean;
  onAddingChange?: (adding: boolean) => void;
  /**
   * Which shape the list is in. The page uses it to keep its "+ Add account" off the screen when
   * there is nothing to add to or no permission to add: an error or a refusal with a button that
   * leads to a sheet that cannot work is a dead end (#557).
   */
  onStateChange?: (state: AccountsPanelState) => void;
  scope: Scope;
}) {
  const { t } = useTranslation();
  const solo = useIsSolo();
  const providers = useQuery(accountProvidersQueryOptions(scope));
  const accounts = useQuery(accountsQueryOptions(scope));
  /*
   * The plan usage, per account, for the rows below (`USAGE-UI`).
   *
   * `myUsageQueryOptions` is the person's own envelope and `planQuotas` is its list; each entry
   * names the account it belongs to, so a row shows ITS usage and never another account's — the
   * rule QUOTA-ID (#38) and CLAUDE-UI (#76) already settled. A provider whose usage the server did
   * not read has no entry, and the row says so instead of showing a zero.
   *
   * Read here, with the other queries and before any early return: a hook after a `return` changes
   * how many run between renders, which React refuses.
   */
  const usage = useQuery({
    ...myUsageQueryOptions(),
    enabled: scope === "me",
  });
  /*
   * Ask the server to read each eligible account's plan usage.
   *
   * `/api/usage/me` only carries the last snapshot; it never asks a provider. The sidebar's rings
   * were the only caller of the per-account read, so opening Settings › AI on a fresh account drew
   * "Usage unavailable" even though the reader worked (#323). Read here, with the same key and
   * five-minute cache as the rings, and merge the answers into this screen's list.
   */
  /*
   * EVERY ACCOUNT WHOSE PROVIDER HAS A READER (#669), plan or key. The filter used to say
   * `kind === "subscription"`, written before the key readers existed: OpenCode Go and
   * CommandCode keep their usage in `quota_snapshot`, and the screen never asked for it and then
   * wrote "No usage data" over it.
   */
  const quotaAccounts = (accounts.data?.accounts ?? []).filter((account) =>
    readsUsage(account.provider),
  );
  const refreshed = useQueries({
    queries: quotaAccounts.map((account) => ({
      queryKey: ["quota-ring", scope, account.id],
      staleTime: 300_000,
      refetchInterval: quotaRefetchInterval,
      retry: false,
      queryFn: async (): Promise<PlanQuota | null> => {
        const base =
          scope === "me"
            ? "/api/me/model-accounts"
            : "/api/admin/model-accounts";
        const response = await tryClient(
          `${base}/${encodeURIComponent(account.id)}/quota`,
          { method: "POST" },
        );
        if (!response.ok) return null;
        const body = (await response.json().catch(() => null)) as {
          quota?: PlanQuota;
          needsReconnect?: boolean;
        } | null;
        if (!body?.quota) return null;
        /*
         * THE READER'S VERDICT ABOUT THE LOGIN (#669). It travels beside the quota, and the row
         * reads it with the rest: a plan the provider refused (`login_expired`) shows Reconnect
         * instead of "Account working".
         */
        return {
          ...body.quota,
          ...(body.needsReconnect === true ? { needsReconnect: true } : {}),
        };
      },
    })),
  });
  /*
   * WHETHER A READING IS STILL ON ITS WAY (#559). The provider read takes about 20 s in production;
   * "Uso indisponível" during that time is a false answer, and the person reads it as no data at
   * all. The row says "Lendo uso…" until its own read settles, and only then falls back to the
   * stored snapshot or to "Uso indisponível".
   */
  const quotaRead = new Map<string, { pending: boolean; empty: boolean }>();
  quotaAccounts.forEach((account, index) => {
    const result = refreshed[index];
    quotaRead.set(account.id, {
      pending: result?.isPending === true,
      empty: result?.data == null,
    });
  });
  const readingIds = new Set(
    quotaAccounts
      .filter((account) => {
        const read = quotaRead.get(account.id);
        if (!read) return false;
        if (read.pending) return true;
        // The per-account route has nothing; the stored envelope may still be arriving.
        return read.empty && scope === "me" && usage.isPending;
      })
      .map((account) => account.id),
  );
  /*
   * The company's list, read only here and only by an administrator, so a person's row can say the
   * same real account is also the company's (ACCOUNT-DUP, #201). The badge follows provider plus
   * `/`, never a label somebody typed.
   */
  const user = useQuery({
    ...currentUserQueryOptions(),
    enabled: scope === "me",
  });
  /*
   * WHETHER AN AI CAN RUN HERE (#560). Without this, an empty company read said agents used the
   * company's AI when there was no account, key or plan to serve them.
   */
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const canRun = catalogue.data?.usable === true;
  const companyAccounts = useQuery({
    ...accountsQueryOptions("company"),
    enabled: scope === "me" && !solo && user.data?.role === "admin",
  });
  const companyIdentities = new Set(
    (companyAccounts.data?.accounts ?? [])
      .map(accountIdentity)
      .filter((identity): identity is string => identity !== null),
  );
  /*
   * Whether an AI already answers, from the same row "Your first day" reads, so the two screens say
   * one thing (BETA-UX-2 #10). Only asked for a person's own page in Solo, where there is no company
   * whose AI could be meant: the AI is the one set up on this computer.
   */
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: scope === "me" && solo,
  });
  const aiAnswers =
    checklist.data?.rows.find((row) => row.id === "model")?.status === "ready";
  const [ownAdding, setOwnAdding] = useState(false);
  const [reconnectProvider, setReconnectProvider] =
    useState<AccountProvider | null>(null);
  const [reconnectMode, setReconnectMode] = useState<"key" | "plan" | null>(
    null,
  );
  const [reconnectAccountId, setReconnectAccountId] = useState<string | null>(
    null,
  );
  const controlled = onAddingChange !== undefined;
  const adding = controlled ? Boolean(addingProp) : ownAdding;
  const setAdding = controlled ? onAddingChange : setOwnAdding;
  const company = scope === "company";

  /*
   * THE SECOND A PAUSED ACCOUNT RETURNS (#690). One clock for the whole list, ticking only while
   * some account has an instant to reach. At that instant the badge says "working" and the list is
   * asked again, so the server's own status replaces the local one without a reload.
   */
  const pauseDeadline = (accounts.data?.accounts ?? []).reduce<number | null>(
    (earliest, account) => {
      const at = pauseInstant(accountPause(account)?.until);
      return at === null
        ? earliest
        : earliest === null
          ? at
          : Math.min(earliest, at);
    },
    null,
  );
  const now = useNow(pauseDeadline !== null);
  useEffect(() => {
    if (pauseDeadline === null) return;
    const wait = pauseDeadline - Date.now();
    if (wait <= 0) {
      void accounts.refetch();
      return;
    }
    const timer = window.setTimeout(
      () => void accounts.refetch(),
      Math.min(wait + 500, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [pauseDeadline, accounts.refetch]);

  const retry = () => {
    void accounts.refetch();
    void providers.refetch();
  };
  const groups = groupByVendor(accounts.data?.accounts ?? []);
  const state: AccountsPanelState =
    providers.isPending || accounts.isPending
      ? "loading"
      : accounts.data == null
        ? accounts.error
          ? "error"
          : "permission"
        : groups.length === 0
          ? "empty"
          : "ready";
  useEffect(() => {
    onStateChange?.(state);
  }, [onStateChange, state]);
  if (state === "loading") return <AccountsLoading />;
  /*
   * AN ANSWER THAT IS NOT A LIST IS A NO, NOT A FAILURE (#555/#557). The server refuses with 403
   * when a team administrator turned personal accounts off, and with 404 on the company's route
   * for somebody who is not an administrator; both are sentences for the person, not an error with
   * a retry. A route that failed is the error state, and its retry asks again.
   */
  if (accounts.data == null)
    return accounts.error ? (
      <AccountsError onRetry={retry} />
    ) : (
      <AccountsPermission company={company} />
    );
  const providerList = providers.data ?? [];
  const byId = new Map(providerList.map((p) => [p.vendor, p]));
  const liveQuotas = refreshed.flatMap((result) =>
    result.data ? [result.data] : [],
  );
  const storedQuotas = planQuotas(usage.data);
  /*
   * THE COMPANY'S ROWS GET THE READING THE ADMIN ROUTE ALREADY GIVES (#557). The screen asked each
   * account for its quota in both scopes and then threw the company's away, so every company row
   * read "Uso indisponível" beside a person's row that showed its own. The request was already
   * being made; this only draws the answer.
   */
  /*
   * A KEY'S STORED READING BELONGS TO ITS OWN PROVIDER'S READER (#669, #606). A key whose provider
   * has a reader now shows what the reader answered; a snapshot filed under a key naming ANOTHER
   * provider is a stale plan reading and is not drawn, and a key with no reader still has no usage
   * to show.
   */
  const keyProviders = new Map(
    (accounts.data.accounts ?? [])
      .filter((account) => account.kind === "api_key")
      .map((account) => [account.id, account.provider]),
  );
  const quotas = [
    ...liveQuotas,
    ...storedQuotas.filter(
      (quota) => !liveQuotas.some((live) => live.accountId === quota.accountId),
    ),
  ].filter((quota) => {
    const keyProvider = quota.accountId
      ? keyProviders.get(quota.accountId)
      : undefined;
    if (keyProvider === undefined) return true;
    return readsUsage(keyProvider) && quota.provider === keyProvider;
  });
  return (
    /*
     * A DIV, NOT A SECTION: the page already opens the section with "Contas conectadas" and its
     * heading, and a nested section would take the page's 32 px between sections, pushing the card
     * away from the title that names it (#557). The 12 px here is the design's gap.
     */
    <div className="mt-3">
      {providers.isError ? (
        <ProviderLoadError onRetry={() => void providers.refetch()} />
      ) : null}
      {groups.length === 0 ? (
        <EmptyAccounts
          adminName={user.data?.adminName ?? null}
          aiAnswers={aiAnswers}
          canRun={canRun}
          company={company}
          onAdd={() => setAdding(true)}
          showAdd={!addOnPage}
          solo={solo}
        />
      ) : (
        <>
          <AccountList
            addAction={add}
            byId={byId}
            companyIdentities={scope === "me" ? companyIdentities : undefined}
            groups={groups}
            now={now}
            onReconnect={(provider, kind, accountId) => {
              setReconnectProvider(provider);
              setReconnectMode(kind === "api_key" ? "key" : "plan");
              setReconnectAccountId(accountId);
              setAdding(true);
            }}
            quotas={quotas}
            readingIds={readingIds}
            scope={scope}
          />
          {company ? (
            <p className="mt-4 text-sm text-muted-foreground">
              {t(
                "People who connect their own account use theirs first. If it runs out, the company's takes over.",
              )}
            </p>
          ) : null}
          <AlternateSection
            byId={byId}
            groups={groups}
            scope={scope}
            strategies={accounts.data.strategies ?? {}}
          />
        </>
      )}
      <AddAccountSheet
        initialAccountId={reconnectAccountId}
        initialMode={reconnectMode}
        initialProvider={reconnectProvider}
        onClose={() => {
          setAdding(false);
          setReconnectProvider(null);
          setReconnectMode(null);
          setReconnectAccountId(null);
        }}
        onRetryProviders={() => void providers.refetch()}
        open={adding}
        providerError={providers.isError}
        providers={providerList}
        scope={scope}
      />
    </div>
  );
}

function ProviderLoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="mb-4 rounded-xl bg-destructive/10 p-4 text-sm text-destructive"
    >
      <p>{t("Couldn't load the list of AI providers. Try again.")}</p>
      <Button
        className="mt-2"
        onClick={onRetry}
        size="sm"
        type="button"
        variant="outline"
      >
        {t("Try again")}
      </Button>
    </div>
  );
}

/** A Claude Plan account, listed here by the server from Claude Code's own login. */
function isClaudeCode(account: ModelAccount): boolean {
  return account.provider === "claude-code";
}

/**
 * The minimum a provider has to be for the heading, from the catalogue's own name and mark. Used
 * only where the providers route did not answer; nothing is picked from it.
 */
function minimalProvider(vendor: string): AccountProvider {
  return {
    vendor,
    label: vendor,
    keyProvider: null,
    subscriptionProvider: null,
    keyUrl: null,
    perPersonKey: false,
    acceptsSubscription: false,
    available: false,
  };
}

/**
 * A Claude row's provider when the providers route did not answer (#467).
 *
 * THE ROW NEEDED SOMETHING THE SERVER COULD NOT GIVE. `provider` comes from the providers list, and
 * with that route failing it was null: the row said "Use Reconnect" and drew no button, because the
 * button is built from the provider. The person was left without a way out exactly when the screen
 * was telling them to take it.
 *
 * This is the minimum the sign-in path needs, and only for Claude, whose plan flow (`anthropic`,
 * "plan") reads nothing else from the list. Another vendor gets no such stand-in: inventing a plan
 * provider for one the server did not confirm is how a button appears and then fails.
 */
const CLAUDE_WITHOUT_LIST: AccountProvider = {
  ...minimalProvider("anthropic"),
  label: "Claude",
  keyProvider: "anthropic",
  subscriptionProvider: "anthropic",
  perPersonKey: true,
  acceptsSubscription: true,
  available: true,
};

/** The provider a row's sign-in uses, inventing nothing for anyone but Claude. */
function providerForRow(
  account: ModelAccount,
  provider: AccountProvider | null,
): AccountProvider | null {
  if (provider) return provider;
  return isClaudeCode(account) ? CLAUDE_WITHOUT_LIST : null;
}

/**
 * Whether this account's provider has a usage reader (#669): a plan by subscription, or a key, as
 * OpenCode Go and CommandCode are. "No usage data" is the truth only for a provider without one.
 */
const readsUsage = (provider: string) => QUOTA_PROVIDERS.includes(provider);

/** The reading the row headlines: the main window's share, and when it comes back. */
function quotaHeadline(quota: PlanQuota | null, t: TFunction): string {
  const readable = (quota?.windows ?? []).filter(
    (window) => remainingPercent(window) !== null,
  );
  /*
   * THE WINDOW THAT CONSTRAINS THE ACCOUNT (#559): the one with the least left, not the first one
   * the plan measures. CommandCode's session can be full while its month is at 0% — the month is
   * what stops the account, and it is what the line has to say. A tie keeps the design's order
   * (session, week, month), so two windows at 0% read as the session.
   */
  const order = ["session", "week", "month", "week_model", "other"];
  const main = readable.reduce<(typeof readable)[number] | null>(
    (tightest, window) => {
      if (!tightest) return window;
      const left = remainingPercent(window) ?? 0;
      const current = remainingPercent(tightest) ?? 0;
      if (left < current) return window;
      if (
        left === current &&
        order.indexOf(window.key) < order.indexOf(tightest.key)
      )
        return window;
      return tightest;
    },
    null,
  );
  if (!main) return t("Usage unavailable");
  /*
   * NUMBERS STAY WITH THEIR UNITS (#557, the guide's rule): "5 h 29 min" breaking between "5" and
   * "h" read as two facts, and "94% restante" split the same way. The spaces inside each phrase
   * are non-breaking; the summary breaks between its "·" parts, which is where it should.
   */
  const headline = t("{{percent}}% left", {
    percent: Math.round(remainingPercent(main) ?? 0),
  }).replace(" ", "\u00A0");
  const back = untilReset(main.resetAt);
  return back
    ? `${headline} · ${t("renews in {{time}}", { time: back }).replaceAll(" ", "\u00A0")}`
    : headline;
}

/** "Claude · Assinatura · 62% restante · renova em 3 d", the row's one line of detail. */
function accountSummary(
  account: ModelAccount,
  provider: AccountProvider,
  quota: PlanQuota | null,
  reading: boolean,
  t: TFunction,
  _language: string,
  now: number,
): string {
  /*
   * THE SAME STATE THE BADGE DRAWS (#557). `accountState` reads the server's `invalid` as
   * "needs attention", while the row has always called that "needs reconnecting": the summary and
   * the badge have to say the same thing, or a person reads two states on one line. A pause whose
   * instant has passed is already back (#690).
   */
  const state =
    accountNeedsReconnect(account) || quota?.needsReconnect === true
      ? "reconnect"
      : accountStateAt(account, now);
  /*
   * SAID ONCE (#690, CEO 05/12): the badge beside the row already reads any state other than
   * working ("Too many requests · back in 30 s", "Needs reconnecting"), so the summary stops at the kind
   * of account rather than saying it again. Only a working account adds its usage here.
   */
  const third =
    state !== "ok"
      ? null
      : !readsUsage(account.provider)
        ? t("No usage data for this account")
        : reading
          ? t("Reading usage…")
          : quotaHeadline(quota, t);
  return [
    brandName(provider, t),
    account.kind === "subscription" ? t("Plan") : t("Key"),
    third,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Why the usage is not there, in the person's words, from the server's code. */
function usageReasonOf(
  account: ModelAccount,
  quota: PlanQuota | null,
  rowProvider: AccountProvider | null,
  t: TFunction,
): string {
  if (quota?.unavailableReason)
    return (
      reasonText(t, quota.unavailableReason) ??
      t("No usage data for this account")
    );
  if (accountNeedsReconnect(account))
    return rowProvider
      ? t("Reconnect this account to read its usage.")
      : t(
          "The provider list didn't load, so this account can't be reconnected yet.",
        );
  if (!readsUsage(account.provider))
    return account.kind === "api_key"
      ? t("This account uses a key; usage isn't reported here.")
      : t("No usage data for this account");
  return t("No usage data for this account");
}

/** The block that takes the list's place while the two routes are being read. */
function AccountsLoading() {
  const { t } = useTranslation();
  return (
    <div data-slot="accounts-loading">
      <SettingsLoading label={t("Loading accounts…")} rows={2} />
    </div>
  );
}

function AccountsError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <SettingsError
      description={t("Your data is still saved.")}
      onRetry={onRetry}
      title={t("Couldn't load the accounts. Try again in a moment.")}
    />
  );
}

/** The edition's answer when the route is not served for this person: a sentence, not an error. */
function AccountsPermission({ company }: { company: boolean }) {
  const { t } = useTranslation();
  return (
    <p
      className="flex items-start gap-2.5 rounded-xl border border-border bg-bg-surface px-3.5 py-2.5 text-foreground text-sm"
      role="status"
    >
      <IconInfoCircle
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      {company
        ? t("Only administrators connect the company's accounts.")
        : t("Your administrator turned off connecting your own account.")}
    </p>
  );
}

function EmptyAccounts({
  adminName,
  aiAnswers,
  canRun,
  company,
  onAdd,
  showAdd,
  solo,
}: {
  /** A member's administrator, so the missing-account sentence can name somebody (#560). */
  adminName: string | null;
  aiAnswers: boolean;
  canRun: boolean;
  company: boolean;
  onAdd: () => void;
  /** False when the page's section title already carries the press. */
  showAdd: boolean;
  solo: boolean;
}) {
  const { t } = useTranslation();
  const description = company
    ? canRun
      ? t("Until you add one, agents use the installation's AI.")
      : t(
          "Your agents don't work without an AI account. Add the company's to get started.",
        )
    : solo
      ? aiAnswers
        ? t(
            "Your agents already answer with the AI set up on this computer. Add an account to use your own.",
          )
        : t("Add an AI account so your agents can work.")
      : canRun
        ? t(
            "Today your agents use the company's AI. Add yours to use your own key.",
          )
        : adminName
          ? t(
              "Agents don't work without an AI account. Ask {{name}} to connect the company's, or add your own.",
              { name: adminName },
            )
          : t(
              "Agents don't work without an AI account. Ask an administrator to connect the company's, or add your own.",
            );
  return (
    <div data-slot="accounts-empty">
      <SettingsEmpty
        action={
          showAdd ? (
            <Button onClick={onAdd} size="sm" type="button">
              {t("+ Add account")}
            </Button>
          ) : undefined
        }
        description={description}
        icon={<IconSparkles />}
        title={
          company ? t("No company account yet.") : t("No account of yours yet.")
        }
      />
    </div>
  );
}

type AccountEntry = { account: ModelAccount; pool: Pool; vendor: string };

/**
 * THE ACCOUNTS, ONE CARD WITH A ROW EACH (#557).
 *
 * Before, every vendor was a card the size of its queue, with the usage bars inside each account:
 * three Claude accounts took a screen and a half, and the page read as five pages stacked. The
 * design keeps one card for all of them, one line per account, and moves the bars and the actions
 * (rename, order, remove, refresh) into the Manage sheet. The order is the server's: vendors as
 * they arrive, accounts by their queue position.
 */
function AccountList({
  addAction,
  byId,
  companyIdentities,
  groups,
  now,
  onReconnect,
  quotas,
  readingIds,
  scope,
}: {
  addAction?: ReactNode;
  byId: Map<string, AccountProvider>;
  companyIdentities?: Set<string>;
  groups: ReturnType<typeof groupByVendor>;
  /** The shared clock of the list, for a paused account's reason and return (#690). */
  now: number;
  onReconnect: (
    provider: AccountProvider,
    kind: "api_key" | "subscription",
    accountId: string,
  ) => void;
  quotas: PlanQuota[];
  /** The accounts whose usage is still being read (#559). */
  readingIds: ReadonlySet<string>;
  scope: Scope;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const entries: AccountEntry[] = groups.flatMap(({ vendor, pools }) =>
    pools.flatMap((pool) =>
      pool.accounts.map((account) => ({ account, pool, vendor })),
    ),
  );
  /*
   * AN ACCOUNT THAT SIGNS IN AGAIN IS READ AGAIN (#467). The reading the row held is about the
   * login that is gone, and it would stay for five minutes; the state is part of the signature so
   * the transition itself (invalid -> ok, or a new reason) asks for a new reading.
   */
  const stateOf = (account: ModelAccount) =>
    `${account.status}:${account.reconnectReason ?? ""}`;
  const listedSig = entries
    .map(({ account }) => `${account.id}:${stateOf(account)}`)
    .join("|");
  const lastState = useRef<Map<string, string>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature IS the list.
  useEffect(() => {
    for (const { account } of entries) {
      const state = stateOf(account);
      const before = lastState.current.get(account.id);
      if (before !== undefined && before !== state)
        void queryClient.resetQueries({
          queryKey: ["quota-ring", scope, account.id],
        });
      lastState.current.set(account.id, state);
    }
  }, [listedSig]);
  const [managingId, setManagingId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState(false);
  const [notes, setNotes] = useState<
    Record<string, { text: string; tone: "ok" | "error" }>
  >({});
  const managed = entries.find((entry) => entry.account.id === managingId);
  const close = () => {
    setManagingId(null);
    setRenaming(false);
    setError(false);
  };
  const open = (accountId: string) => {
    setManagingId(accountId);
    setRenaming(false);
    setError(false);
  };
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: accountKeys.list(scope) });
  const fail = () => setError(true);
  const move = useMutation({
    mutationFn: (input: { id: string; priority: number }) =>
      moveAccount(scope, input.id, input.priority),
    onSuccess: () => {
      setError(false);
      void refresh();
    },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => removeAccount(scope, id),
    onSuccess: () => {
      setError(false);
      close();
      void refresh();
    },
    onError: fail,
  });
  const rename = useMutation({
    mutationFn: (input: { id: string; label: string }) =>
      renameAccount(scope, input.id, input.label),
    onSuccess: () => {
      setRenaming(false);
      setError(false);
      void refresh();
    },
    onError: fail,
  });
  const busy = move.isPending || remove.isPending || rename.isPending;
  /*
   * THE SAME READING "Refresh usage" ASKS FOR, now inside the sheet (#467). A refusal about the
   * login reloads the list, so the badge and the row change at once; a reading is written under the
   * ring's own key, and the month's total is asked again.
   */
  const refreshUsage = async (account: ModelAccount) => {
    const put = (text: string, tone: "ok" | "error") =>
      setNotes((current) => ({ ...current, [account.id]: { text, tone } }));
    setNotes((current) => {
      const { [account.id]: _gone, ...rest } = current;
      return rest;
    });
    const generic = t("Couldn't read this account's usage. Try again.");
    try {
      const response = await tryClient(
        `${scope === "me" ? "/api/me/model-accounts" : "/api/admin/model-accounts"}/${encodeURIComponent(account.id)}/quota?fresh=1`,
        { method: "POST" },
      );
      const body = (await response.json().catch(() => null)) as {
        quota?: PlanQuota;
        message?: unknown;
      } | null;
      if (!response.ok || !body?.quota) {
        const said = reasonText(
          t,
          typeof body?.message === "string" ? body.message : null,
        );
        put(said ?? generic, "error");
        return;
      }
      if (reasonNeedsReconnect(body.quota.unavailableReason)) {
        /*
         * THE ROW LEARNS IT NOW, NOT ON THE NEXT POLL (#669): the fresh reading says the login is
         * gone, so the quota held for this account carries that verdict.
         */
        queryClient.setQueryData(["quota-ring", scope, account.id], body.quota);
        put(
          reasonText(t, body.quota.unavailableReason) ??
            t("Reconnect this account to read its usage."),
          "error",
        );
        void refresh();
        return;
      }
      queryClient.setQueryData(["quota-ring", scope, account.id], body.quota);
      void queryClient.invalidateQueries({
        queryKey: myUsageQueryOptions().queryKey,
      });
      const late =
        isClaudeCode(account) &&
        (body.quota as { stale?: boolean }).stale === true;
      if (body.quota.windows.length > 0)
        put(
          late
            ? (reasonText(t, "read_timeout") ?? generic)
            : t("Usage updated."),
          late ? "error" : "ok",
        );
      else
        put(
          reasonText(t, body.quota.unavailableReason) ??
            t("No usage data for this account"),
          "error",
        );
    } catch {
      put(generic, "error");
    }
  };
  const quotaOf = (accountId: string) =>
    quotas.find((quota) => quota.accountId === accountId) ?? null;
  const reconnectButton = (
    provider: AccountProvider,
    account: ModelAccount,
  ) => (
    <Button
      onClick={() => onReconnect(provider, account.kind, account.id)}
      size="sm"
      type="button"
      variant="secondary"
    >
      {t("Reconnect")}
    </Button>
  );
  return (
    <>
      <div
        className="overflow-hidden rounded-xl border border-border bg-bg-surface"
        data-slot="accounts-card"
      >
        <ul className="m-0 list-none p-0">
          {entries.map(({ account, vendor }) => {
            const provider = byId.get(vendor) ?? null;
            const brand = brandName(provider ?? minimalProvider(vendor), t);
            const rowProvider = providerForRow(account, provider);
            const quota = quotaOf(account.id);
            /*
             * THE ROW ASKS FOR A NEW LOGIN WHEN EITHER SOURCE SAYS SO (#669): the list's own state,
             * or the usage reader's verdict — the only one that sees the provider refuse a renewal
             * while the account still looks signed in.
             */
            const needsReconnect =
              accountNeedsReconnect(account) || quota?.needsReconnect === true;
            const identity = accountIdentity(account);
            const alsoCompany =
              scope === "me" && identity
                ? companyIdentities?.has(identity) === true
                : false;
            return (
              <AccountListRow
                actions={
                  <>
                    {needsReconnect && rowProvider
                      ? reconnectButton(rowProvider, account)
                      : null}
                    {/*
                     * MANAGE STAYS ON A ROW THAT NEEDS RECONNECTING. The design draws only the
                     * Reconnect button there, but the sheet is the only way to rename, move or
                     * remove the account, and a person whose login expired still owns it.
                     */}
                    <Button
                      aria-label={t("Manage {{name}}", {
                        name: accountName(account),
                      })}
                      onClick={() => open(account.id)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {t("Manage")}
                    </Button>
                  </>
                }
                companyBadge={
                  alsoCompany ? (
                    <Badge tone="neutral">{t("Also the company's")}</Badge>
                  ) : undefined
                }
                key={account.id}
                markId={
                  accountMarkId(account.provider) ??
                  accountMarkId(account.vendor)
                }
                markName={brand}
                name={accountName(account)}
                onOpen={() => open(account.id)}
                reconnect={
                  needsReconnect && rowProvider
                    ? reconnectButton(rowProvider, account)
                    : undefined
                }
                status={
                  <AccountStateBadge
                    now={now}
                    pause={accountPause(account)}
                    pausedUntil={account.pausedUntil}
                    state={
                      needsReconnect
                        ? "reconnect"
                        : accountStateAt(account, now)
                    }
                  />
                }
                summary={accountSummary(
                  account,
                  provider ?? minimalProvider(vendor),
                  quota,
                  readingIds.has(account.id),
                  t,
                  i18n.language,
                  now,
                )}
              />
            );
          })}
        </ul>
      </div>
      {addAction}
      <p className="mt-3 text-muted-foreground text-xs">
        {t(
          "Each account has Manage: rename it, refresh its usage, move it, or remove it. Claude accounts cannot be reordered.",
        )}
      </p>
      {managed ? (
        <ManageSheet
          account={managed.account}
          brand={brandName(
            byId.get(managed.vendor) ?? minimalProvider(managed.vendor),
            t,
          )}
          busy={busy}
          canMoveDown={
            !isClaudeCode(managed.account) &&
            managed.pool.accounts.findIndex(
              (account) => account.id === managed.account.id,
            ) <
              managed.pool.accounts.length - 1
          }
          canMoveUp={
            !isClaudeCode(managed.account) &&
            managed.pool.accounts.findIndex(
              (account) => account.id === managed.account.id,
            ) > 0
          }
          canRename={!isClaudeCode(managed.account)}
          error={error}
          moveDownReason={
            isClaudeCode(managed.account)
              ? t(
                  "Claude accounts are managed by Claude Code and cannot be reordered.",
                )
              : t("This account is already last.")
          }
          moveUpReason={
            isClaudeCode(managed.account)
              ? t(
                  "Claude accounts are managed by Claude Code and cannot be reordered.",
                )
              : t("This account is already first.")
          }
          note={notes[managed.account.id]}
          now={now}
          onClose={close}
          onMoveDown={() =>
            move.mutate({
              id: managed.account.id,
              priority:
                managed.pool.accounts.findIndex(
                  (account) => account.id === managed.account.id,
                ) + 1,
            })
          }
          onMoveUp={() =>
            move.mutate({
              id: managed.account.id,
              priority:
                managed.pool.accounts.findIndex(
                  (account) => account.id === managed.account.id,
                ) - 1,
            })
          }
          onRefresh={() => void refreshUsage(managed.account)}
          onRemove={() => remove.mutateAsync(managed.account.id)}
          onRename={(label) => rename.mutate({ id: managed.account.id, label })}
          quota={quotaOf(managed.account.id)}
          reading={readingIds.has(managed.account.id)}
          reconnectText={reasonText(t, managed.account.reconnectReason)}
          renaming={renaming}
          setRenaming={setRenaming}
          usageReason={usageReasonOf(
            managed.account,
            quotaOf(managed.account.id),
            providerForRow(managed.account, byId.get(managed.vendor) ?? null),
            t,
          )}
        />
      ) : null}
    </>
  );
}

/**
 * "MANAGE", THE SHEET THE ROW OPENS (#557): the usage bars that left the list, and the four actions
 * the row used to carry. The words are the ones the row and the old ⋯ menu already used, so the
 * flow is the same; only the place changed.
 */
function ManageSheet({
  account,
  brand,
  busy,
  canMoveDown,
  canMoveUp,
  canRename,
  error,
  moveDownReason,
  moveUpReason,
  note,
  now,
  onClose,
  onMoveDown,
  onMoveUp,
  onRefresh,
  onRemove,
  onRename,
  quota,
  reading,
  reconnectText,
  renaming,
  setRenaming,
  usageReason,
}: {
  account: ModelAccount;
  brand: string;
  busy: boolean;
  canMoveDown: boolean;
  canMoveUp: boolean;
  canRename: boolean;
  error: boolean;
  moveDownReason: string;
  moveUpReason: string;
  note?: { text: string; tone: "ok" | "error" };
  /** The shared clock of the list, so the sheet's badge says the same second as the row. */
  now: number;
  onClose: () => void;
  onMoveDown: () => void;
  onMoveUp: () => void;
  onRefresh: () => void;
  onRemove: () => Promise<unknown>;
  onRename: (label: string) => void;
  quota: PlanQuota | null;
  /** The account's own reading is still on its way (#559). */
  reading: boolean;
  /** Why the sign-in is gone, from the server's code, when it says (#467). */
  reconnectText?: string | null;
  renaming: boolean;
  setRenaming: (renaming: boolean) => void;
  usageReason: string;
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open
    >
      <SheetContent
        className="w-full! overflow-y-auto sm:max-w-[520px]!"
        side="right"
      >
        <SheetHeader>
          <SheetTitle className="[overflow-wrap:anywhere]">
            {accountName(account)}
          </SheetTitle>
          <SheetDescription>
            {brand} · {account.kind === "subscription" ? t("Plan") : t("Key")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-6 px-4 pb-6">
          <div className="flex flex-wrap items-center gap-2">
            <AccountStateBadge
              now={now}
              pause={accountPause(account)}
              pausedUntil={account.pausedUntil}
              state={
                accountNeedsReconnect(account) || quota?.needsReconnect === true
                  ? "reconnect"
                  : accountStateAt(account, now)
              }
            />
          </div>
          <section aria-label={t("Usage")}>
            <h3 className="mb-3 font-medium text-sm">{t("Usage")}</h3>
            {reading ? (
              <p className="text-muted-foreground text-sm" role="status">
                {t("Reading usage…")}
              </p>
            ) : (
              <PlanUsage
                className="w-full"
                empty={usageReason}
                markId={markIdOf(account.vendor)}
                name={brand}
                showProvider={false}
                windows={
                  accountNeedsReconnect(account) ||
                  quota?.needsReconnect === true
                    ? []
                    : (quota?.windows ?? [])
                }
              />
            )}
            {reconnectText ? (
              <p className="mt-3 text-muted-foreground text-xs">
                {reconnectText}
              </p>
            ) : null}
            {note ? (
              <p
                className={cn(
                  "mt-3 text-xs",
                  note.tone === "error"
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
                role={note.tone === "error" ? "alert" : "status"}
              >
                {note.text}
              </p>
            ) : null}
          </section>
          <div className="flex flex-wrap gap-2">
            {canRename ? (
              <Button
                onClick={() => setRenaming(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                <IconPencil aria-hidden="true" />
                {t("Rename")}
              </Button>
            ) : null}
            <Button
              disabled={busy}
              onClick={onRefresh}
              size="sm"
              type="button"
              variant="outline"
            >
              <IconRefresh aria-hidden="true" />
              {t("Refresh usage")}
            </Button>
            <Button
              disabled={busy || !canMoveUp}
              onClick={onMoveUp}
              size="sm"
              title={canMoveUp ? undefined : moveUpReason}
              type="button"
              variant="outline"
            >
              <IconArrowUp aria-hidden="true" />
              {t("Move up")}
            </Button>
            <Button
              disabled={busy || !canMoveDown}
              onClick={onMoveDown}
              size="sm"
              title={canMoveDown ? undefined : moveDownReason}
              type="button"
              variant="outline"
            >
              <IconArrowDown aria-hidden="true" />
              {t("Move down")}
            </Button>
          </div>
          {renaming ? (
            <AccountNameField
              account={account}
              busy={busy}
              onCancel={() => setRenaming(false)}
              onSave={onRename}
            />
          ) : null}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {t("That didn't work. Try again in a moment.")}
            </p>
          ) : null}
          <div className="border-border border-t pt-4">
            {confirming ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void onRemove()}
                  size="sm"
                  type="button"
                  variant="destructive"
                >
                  {t("Remove")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("Cancel")}
                </Button>
              </div>
            ) : (
              <Button
                onClick={() => setConfirming(true)}
                size="sm"
                type="button"
                variant="destructive"
              >
                <IconTrash aria-hidden="true" />
                {t("Remove")}
              </Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * "COMO ALTERNAR", A SECTION OF ITS OWN (#557).
 *
 * The choice used to live on the vendor's card header, one card per vendor; with one card for every
 * account it needs its own place. One row per queue with two or more accounts: the provider's name,
 * what the chosen way does, and the selector. A queue with one account has nothing to alternate, so
 * the whole section goes away, as the design says.
 */
function AlternateSection({
  byId,
  groups,
  scope,
  strategies,
}: {
  byId: Map<string, AccountProvider>;
  groups: ReturnType<typeof groupByVendor>;
  scope: Scope;
  strategies: Record<string, Strategy | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const choose = useMutation({
    mutationFn: (input: { provider: string; strategy: Strategy }) =>
      setStrategy(scope, input.provider, input.strategy),
    onSuccess: () =>
      void queryClient.invalidateQueries({
        queryKey: accountKeys.list(scope),
      }),
  });
  const rows = groups.flatMap(({ vendor, pools }) =>
    pools
      .filter((pool) => pool.accounts.length > 1)
      .map((pool) => ({ pool, vendor })),
  );
  if (rows.length === 0) return null;
  const labels: Record<Strategy, [string, string]> = {
    fill_first: [
      t("Use the first until it runs out"),
      t("Moves to the next only when the first stops or has no balance."),
    ],
    round_robin: [
      t("Alternate between them"),
      t("Takes turns on each conversation, so the accounts wear evenly."),
    ],
    least_used: [
      t("The least used"),
      t("Always picks the account that has worked the least so far."),
    ],
  };
  const perVendor = new Map<string, number>();
  for (const row of rows)
    perVendor.set(row.vendor, (perVendor.get(row.vendor) ?? 0) + 1);
  return (
    <section aria-label={t("How to alternate")} className="mt-8">
      <h2 className="font-semibold text-[15px] text-foreground">
        {t("How to alternate")}
      </h2>
      <p className="mt-0.5 text-muted-foreground text-xs">
        {t("Shown when there are two or more accounts.")}
      </p>
      <div className="mt-3 overflow-hidden rounded-xl border border-border bg-bg-surface">
        {rows.map(({ pool, vendor }) => {
          const provider = byId.get(vendor) ?? minimalProvider(vendor);
          const name = brandName(provider, t);
          const title =
            (perVendor.get(vendor) ?? 0) > 1
              ? `${name} · ${pool.accounts[0]?.kind === "subscription" ? t("Plan") : t("Key")}`
              : name;
          const chosen =
            strategies[pool.provider] != null || picked.has(pool.provider);
          const strategy = strategies[pool.provider] ?? "fill_first";
          return (
            <div
              className="flex flex-col gap-3 border-b border-border px-4 py-3 last:border-b-0 md:flex-row md:items-center md:gap-4"
              key={pool.provider}
            >
              {/*
               * THE ICON SITS WITH THE TITLE, NEVER ON A LINE OF ITS OWN (#557, the 390 design's
               * "cabeça" row): icon 20 + the text beside it, and the selector under them, full
               * width; at 1440 the same head takes the room the 220 px selector leaves.
               */}
              <div className="flex min-w-0 flex-1 items-center gap-4">
                <IconArrowsShuffle
                  aria-hidden="true"
                  className="size-5 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-foreground text-sm">
                    {t("How to alternate")} · {title}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {chosen
                      ? labels[strategy][1]
                      : t(
                          "No way chosen yet: the list order applies, the first account first.",
                        )}
                  </p>
                </div>
              </div>
              <select
                aria-label={`${t("How to alternate")} · ${name}`}
                className="h-8 w-full shrink-0 rounded-lg border border-border-strong bg-bg-canvas px-2.5 text-[13px] text-foreground md:w-[220px]"
                disabled={choose.isPending}
                onChange={(event) => {
                  const next = event.target.value as Strategy;
                  setPicked((current) => new Set(current).add(pool.provider));
                  choose.mutate({
                    provider: pool.provider,
                    strategy: next,
                  });
                }}
                value={chosen ? strategy : ""}
              >
                {chosen ? null : (
                  <option disabled value="">
                    {t("Choose…")}
                  </option>
                )}
                {STRATEGIES.map((id) => (
                  <option key={id} value={id}>
                    {labels[id][0]}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The name field, in place: Enter saves, Esc cancels, and the name is the person's to change. */
function AccountNameField({
  account,
  busy,
  onCancel,
  onSave,
}: {
  account: ModelAccount;
  busy: boolean;
  onCancel: () => void;
  onSave: (label: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(accountName(account));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const commit = () => {
    const next = draft.trim();
    // An empty or unchanged name is a cancel, never a request the server would refuse.
    if (!next || next === accountName(account)) onCancel();
    else onSave(next);
  };
  return (
    <Input
      aria-label={t("Account name")}
      autoComplete="off"
      className="h-8 px-2 text-[15px]"
      disabled={busy}
      maxLength={80}
      onBlur={commit}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      ref={input}
      value={draft}
    />
  );
}

function AddAccountSheet({
  open,
  onClose,
  providers,
  providerError,
  onRetryProviders,
  scope,
  initialProvider,
  initialMode,
  initialAccountId,
}: {
  open: boolean;
  onClose: () => void;
  providers: AccountProvider[];
  providerError: boolean;
  onRetryProviders: () => void;
  scope: Scope;
  /** Set when the person pressed Reconnect on an account (#197): opens straight into its sign-in. */
  initialProvider?: AccountProvider | null;
  /** The account's kind, so a key account opens in the key and a plan account in the plan. */
  initialMode?: "key" | "plan" | null;
  /** The row being reconnected; the key form sends it so the server replaces instead of adding. */
  initialAccountId?: string | null;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<AccountProvider | null>(null);
  useEffect(() => {
    if (open) setChosen(initialProvider ?? null);
  }, [open, initialProvider]);
  const done = () => {
    setChosen(null);
    onClose();
  };
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) done();
      }}
      open={open}
    >
      <SheetContent
        className="w-full! overflow-y-auto sm:max-w-[520px]!"
        side="right"
      >
        <SheetHeader>
          <SheetTitle>
            {initialProvider ? t("Reconnect account") : t("Add account")}
          </SheetTitle>
          <SheetDescription>
            {chosen
              ? brandName(chosen, t)
              : t(
                  "Choose the provider. Then sign in with a plan or paste a key.",
                )}
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          {chosen ? (
            <AddFlow
              initialMode={initialMode ?? undefined}
              reconnectAccountId={initialAccountId}
              heading={(text) => (
                <h3 className="mb-3 text-xl font-semibold tracking-tight">
                  {text}
                </h3>
              )}
              key={chosen.vendor}
              onAdded={() => {
                void queryClient.invalidateQueries({
                  queryKey: accountKeys.all,
                });
                /*
                 * THE CATALOGUE IS A DIFFERENT QUERY, AND IT IS THE ONE THE SCREEN DRAWS (#456).
                 * Connecting an account is exactly what turns "Nenhum modelo pode rodar ainda" into a
                 * list of models, and the catalogue is held for five minutes: without this, the
                 * person connects a plan and keeps reading the old answer — the bug the CEO hit from
                 * the other side, where a working plan looked like no AI at all.
                 */
                void queryClient.invalidateQueries({ queryKey: modelKeys.all });
                done();
              }}
              onBack={() => setChosen(null)}
              provider={chosen}
              scope={scope}
            />
          ) : providerError ? (
            <ProviderLoadError onRetry={onRetryProviders} />
          ) : (
            <ProviderPicker
              onPick={setChosen}
              providers={providers}
              rowSize="size-6"
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
