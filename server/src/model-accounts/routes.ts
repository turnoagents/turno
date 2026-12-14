import { Hono, type MiddlewareHandler } from "hono";
import { sanitizeProviderError } from "../agents/reserve-lifecycle";
import { type AppVariables, requireAdmin } from "../auth/guards";
import {
  ACCOUNT_STRATEGIES,
  type AccountStrategy,
} from "../db/schema/model-settings";
import {
  type createModelAccountsPool,
  ModelAccountOperationError,
  type Scope,
} from "./pool";
import { type PauseReason, readPoolFromHome } from "./pool-reader";
import {
  createProviderCatalogue,
  type ProviderCatalogue,
} from "./provider-catalogue";
import {
  type PlanQuotaEntry,
  parseQuotaLine,
  planQuotaFor,
  type QuotaSnapshot,
  quotaIsFresh,
  supportsPlanQuota,
} from "./quota";
import { accountStatus } from "./status";
import type { ModelAccountStore } from "./store";
import {
  createLoginRegistry,
  LoginError,
  type LoginSession,
  supportsSubscriptionLogin,
} from "./subscriptions";
import type { CachedUsage, UsageCache } from "./usage-cache";
import { supportsProbe, validateAccountKey } from "./validation";
import { groupProviders, vendorOf } from "./vendors";

/** What this router needs from the Claude Plan accounts. */
/** How long "Refresh usage" waits for the reading before answering what it has. */
const FRESH_USAGE_MS = 20_000;
/**
 * How long an ordinary quota request waits for a first reading before answering `not_read_yet`
 * (#559). The refresh keeps running; the screen's ring already polls while the answer says so.
 */
const QUOTA_WAIT_MS = 2_000;
/** How long one account's quota read may run before it is stored as `read_timeout`, for that account. */
const QUOTA_ACCOUNT_TIMEOUT_MS = 8_000;

export type ClaudeCodeSource = {
  list(ownerUserId: string): Promise<{
    accounts: Array<{
      id: string;
      label: string;
      email: string | null;
      plan: string | null;
      connected: boolean;
      /** The login is gone and has to be made again; the screen says so instead of "invalid". */
      needsReconnect?: boolean;
      /** Why, as a code from the closed vocabulary (`claude-code.ts`); the screen translates it. */
      reconnectReason?: string | null;
      createdAt: string;
    }>;
  }>;
  usage(
    ownerUserId: string,
    accountId: string,
  ): Promise<{
    plan: string | null;
    source: string;
    windows: Array<{
      key: "session" | "week" | "week_model" | "month" | "other";
      usedPercent: number | null;
      resetAt: string | null;
      scope: "account" | "model";
    }>;
    /** A code from the closed vocabulary; the screen translates it. */
    unavailableReason: string | null;
    needsReconnect?: boolean;
  }>;
  remove(ownerUserId: string, accountId: string): Promise<boolean>;
  /** Optional priority reorder for Claude Plan accounts (#715). */
  reorder?(
    ownerUserId: string,
    accountId: string,
    priority: number,
  ): Promise<boolean>;
  /** Optional enable/disable toggle without deleting the Claude Plan login (#715). */
  setEnabled?(
    ownerUserId: string,
    accountId: string,
    enabled: boolean,
  ): Promise<boolean>;
  /** Fast existence check backed by `accounts.json` without spawning the CLI (#757 / #436). */
  hasAccount?(ownerUserId: string, accountId: string): Promise<boolean>;
  /** Drop cached `list()` entries for one owner (or all owners) after account mutations. */
  invalidateList?(ownerUserId?: string): void;
};

/** The provider a Claude Plan account is listed under, and the prefix of its id here. */
export const CLAUDE_CODE_PROVIDER = "claude-code";
const CLAUDE_CODE_PREFIX = "claude-code:";

/** The provider an xAI Plan account is listed under, and the prefix of its id here. */
export const GROK_PROVIDER = "xai-oauth";
const GROK_PREFIX = "grok:";

type PoolEntry = {
  id: string;
  priority: number;
  status: string;
  /** Epoch seconds when Hermes will try this account again, or null. */
  pausedUntil: number | null;
  pauseReason?: PauseReason | null;
  lastErrorCode: number | null;
  lastErrorMessage?: string | null;
  enabled?: boolean;
};
type ModelAccountRow = Awaited<ReturnType<ModelAccountStore["list"]>>[number];
type PoolResult = {
  accounts: PoolEntry[];
  strategy: string;
  createdId: string | null;
};
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const providerPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A value the pool reported as one of ours, or null when it is not one of the three. */
function knownStrategy(value: string): AccountStrategy | null {
  return (ACCOUNT_STRATEGIES as readonly string[]).includes(value)
    ? (value as AccountStrategy)
    : null;
}

/**
 * What an account may be called.
 *
 * THE SAME RULE FOR CREATING AND FOR RENAMING, in one place. This screen lets a person keep several
 * accounts with one provider, so the name is the only thing telling them apart: a name is letters,
 * digits, spaces and `. _ -`, up to 80 characters, and it is never the key itself — a pasted key in
 * the name field would put the secret on the screen, in a label, and in every answer that carries
 * the account.
 *
 * An empty name is refused rather than replaced: the caller picks the default, so what is stored is
 * what the person will read.
 */
const labelPattern = /^[\p{L}\p{N}_ .-]{1,80}$/u;
function validLabel(label: unknown, secret?: string): label is string {
  return (
    typeof label === "string" &&
    // A name of spaces only is not a name, and it would draw an unnamed row.
    label.trim().length > 0 &&
    labelPattern.test(label) &&
    (secret === undefined || !label.includes(secret))
  );
}

/** Scope and pool home are derived from the authenticated actor, never from a request. */
export function createModelAccountsRoutes(deps: {
  pool: ReturnType<typeof createModelAccountsPool>;
  /**
   * The provider list, cached per process (#415). Absent builds one over `pool`; tests pass their
   * own to count spawns without a helper.
   */
  providerCatalogue?: ProviderCatalogue;
  /**
   * Reads one provider's pool from disk (#415, round 3). Absent uses `pool-reader` over the scope's
   * `HERMES_HOME`, which is what production wants.
   *
   * INJECTABLE BECAUSE A TEST'S POOL IS THE POINT. Several suites here build a fake pool — orphan
   * rows, an interrupted removal, a login that just finished — and the fake only exists behind
   * `pool.invoke`. A reader that always went to the real `auth.json` would ignore the fake and answer
   * from an empty home, which is exactly the regression this parameter exists to prevent. A suite
   * that wants to exercise file reading leaves this out and writes a real fixture in a temp home.
   */
  readPool?: (scope: Scope, provider: string) => Promise<PoolResult | null>;
  store: ModelAccountStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /** Called after an account is added or removed, with the count before and after. */
  onAccountsChanged?: (scope: Scope, before: number, after: number) => void;
  company: boolean;
  /**
   * Whether this company has one person and may use that person's Claude Plan, as the CEO's
   * subscription serves a company of one (#204/#231). Absent or false keeps the company list from
   * showing or acting on a personal Claude account.
   */
  companyAlone?: () => Promise<boolean>;
  personalEnabled: () => boolean;
  /**
   * Whether subscription plans can be added here.
   *
   * It was `intelligence`, and false on every postgres deployment: the logins used to be
   * Intelligence's. They are Hermes' now — the pool spawns `hermes-model-login.py` from the server's
   * own runtime — so a desktop install can offer them like any other deployment, and the stale gate
   * was why My AI listed no provider with a "sign in with the plan" option at all.
   */
  subscriptions?: () => boolean;
  request?: typeof fetch;
  /**
   * The Claude Plan accounts (the official Claude Code's own login), listed here beside the Hermes
   * accounts so My AI accounts and the usage rings show them (CEO, 14/11: an authorized Claude
   * account appeared nowhere). Personal scope always; company scope only when the company has one
   * person (#231), because that subscription is the person's and sharing it is the #204 decision.
   */
  claudeCode?: ClaudeCodeSource;
  /**
   * The last usage reading per person and account (#436). Absent means a read on the request path,
   * which is only right for a caller that has no cache to share.
   */
  claudeUsage?: UsageCache<CachedUsage>;
  grokUsage?: UsageCache<CachedUsage>;
  /**
   * The person's xAI Plan accounts (the official `grok` CLI's own device sign-in), listed here for
   * the same reason the Claude ones are: an authorized xAI account must appear in My AI accounts and
   * in the weekly ring, not only inside its own screen (CEO, 15/11). Personal scope only.
   */
  grokCode?: ClaudeCodeSource;
  /** Overrides the first-reading wait (#559), for tests that cannot spend two seconds. */
  quotaWaitMs?: number;
  /** Overrides the per-account read cap (#559); a slow account becomes `read_timeout` alone. */
  quotaAccountTimeoutMs?: number;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (deps.company) {
      const denied = requireAdmin(c);
      if (denied) return denied;
    } else if (!deps.personalEnabled())
      return c.json({ error: "personal_accounts_disabled" }, 403);
    await next();
  });
  const scopeFor = (userId: string): Scope =>
    deps.company ? { kind: "company" } : { kind: "person", userId };
  const quotaWaitMs = deps.quotaWaitMs ?? QUOTA_WAIT_MS;
  const quotaAccountTimeoutMs =
    deps.quotaAccountTimeoutMs ?? QUOTA_ACCOUNT_TIMEOUT_MS;
  /** Reads in progress per account, so a screen polling four times makes one provider call (#559). */
  const quotaReads = new Map<string, Promise<void>>();
  /** Bumped when a reconnect changes the credential; a read started before it must not land. */
  const quotaGenerations = new Map<string, number>();
  const quotaKey = (scope: Scope, id: string) =>
    `${scope.kind === "company" ? "company" : `person:${scope.userId}`}:${id}`;
  /**
   * Whether a Claude Plan may be listed or acted on here.
   *
   * Personal scope always. Company scope only while the company has one person: the CEO's
   * subscription serves that one-person company, and the second person ends the sharing, as the
   * #204 decision says. A failure to count people answers false, because not sharing is the safe
   * side of the same rule.
   */
  const claudeAllowed = async (): Promise<boolean> => {
    if (!deps.claudeCode) return false;
    if (!deps.company) return true;
    return (await deps.companyAlone?.().catch(() => false)) === true;
  };
  /** The account as the screen receives it: no owner ids, no pool ids, one closed status. */
  const publicAccount = (
    row: ModelAccountRow,
    pool: PoolResult,
    now: number,
  ) => {
    const entry = pool.accounts.find((item) => item.id === row.poolEntryId);
    const state = accountStatus(
      entry
        ? {
            status: entry.status,
            pausedUntil: entry.pausedUntil,
            pauseReason: entry.pauseReason,
            lastErrorCode: entry.lastErrorCode,
          }
        : undefined,
      now,
    );
    return {
      id: row.id,
      provider: row.provider,
      vendor: vendorOf(row.provider),
      label: row.label,
      kind: row.kind,
      priority: entry?.priority ?? row.priority,
      // A listing the provider refused with 401 marked the row (#365): Hermes alone still says ok.
      status:
        state.status === "ok" && row.status === "reconnect"
          ? ("reconnect" as const)
          : state.status,
      pausedUntil: state.pausedUntil,
      pauseReason: state.pauseReason ?? null,
      pause: state.pause ?? null,
      lastError:
        sanitizeProviderError(entry?.lastErrorMessage ?? row.lastError) ?? null,
      enabled: (row.enabled ?? true) && (entry?.enabled ?? true),
      appealUrl: row.appealUrl ?? null,
      accountIdentifier: row.accountIdentifier ?? null,
      createdAt: row.createdAt,
    };
  };
  const unavailable = () => ({
    error: "provider_unreachable",
    message: "Não foi possível verificar a chave no provedor. Tente novamente.",
  });
  /*
   * One list for the whole process (#415): the helper that produces it is a subprocess reading a
   * version-fixed table, so the same answer for everybody is the correct one. The cache — including
   * the rule that a failure is not kept — lives in ./provider-catalogue.
   */
  const catalogue =
    deps.providerCatalogue ?? createProviderCatalogue(deps.pool);

  const providers = async (scope: Scope) => {
    const result = await catalogue(scope);
    // One item per vendor (see vendors.ts). `available` means a key can be checked here, via its
    // key provider; a vendor with only a subscription path is listed but cannot take a key.
    // Rebuilt per request because `subscriptions` is a live predicate.
    return groupProviders(result.providers, deps.subscriptions?.() ?? true).map(
      (item) => ({
        ...item,
        available: item.keyProvider !== null && supportsProbe(item.keyProvider),
      }),
    );
  };

  const syncPriorities = async (
    scope: Scope,
    provider: string,
    pool: PoolResult,
  ) => {
    const rows = await deps.store.list(scope);
    for (const entry of pool.accounts) {
      const row = rows.find(
        (item) => item.provider === provider && item.poolEntryId === entry.id,
      );
      if (row)
        await deps.store.update(scope, row.id, {
          priority: entry.priority,
          status: entry.status,
          lastError:
            entry.lastErrorMessage ??
            (typeof entry.lastErrorCode === "number"
              ? String(entry.lastErrorCode)
              : null),
        });
    }
  };
  routes.get("/providers", async (c) => {
    try {
      return c.json({ providers: await providers(scopeFor(c.var.actor.id)) });
    } catch (error) {
      /*
       * A 502 with no trace made this indistinguishable from a provider outage. Log the two facts
       * that cannot carry a secret — the helper's code (or the filesystem code) and its exit
       * status — and keep the response fixed. The helper's stderr is never read or logged.
       */
      const failure =
        error instanceof ModelAccountOperationError ? error : null;
      console.error(
        JSON.stringify({
          type: "model-account-providers-failed",
          code: failure?.code ?? "providers_unavailable",
          exitCode: failure?.exitCode ?? null,
        }),
      );
      return c.json(
        {
          error: "providers_unavailable",
          message:
            "Não foi possível carregar a lista de provedores de IA. Tente novamente.",
        },
        502,
      );
    }
  });
  routes.get("/", async (c) => {
    try {
      const scope = scopeFor(c.var.actor.id);
      const listed = await deps.store.list(scope);
      const chosen = await deps.store.strategies(scope);
      const strategies: Record<string, AccountStrategy | null> = {};
      const pools = new Map<string, PoolResult>();
      /*
       * ONE SUBPROCESS FOR EVERY PROVIDER (#415, round 2).
       *
       * `invoke("list")` starts the Hermes helper, and almost all of its ~2.7 s is the Python
       * interpreter plus the Hermes import — the work per provider after that is reading a small
       * JSON pool. One call per provider therefore paid the import again for every account the
       * person had. `list-all` reads them all in the single process that is already up.
       *
       * Fallback matters: a deployment whose helper predates `list-all` (an image older than this
       * commit) answers `invalid_operation`, and that must not break the screen. It falls back to
       * one call per provider, in PARALLEL, which is what the previous round shipped.
       */
      const providerNames = [...new Set(listed.map((item) => item.provider))];
      /*
       * THE POOL IS READ FROM FILES, NOT FROM PYTHON (#415, round 3).
       *
       * `invoke("list")` starts Python and imports Hermes. Measured in the CAX11 container the
       * screen runs on, `from agent.credential_pool import load_pool` alone is 1189 ms, and the
       * whole call was ~2.7 s for an answer that lives in a small JSON file. `pool-reader` reads
       * that file — `$HERMES_HOME/auth.json` plus the strategy in `config.yaml` — in a millisecond,
       * and returns the SAME shape the helper prints.
       *
       * A READ THIS CODE CANNOT VOUCH FOR FALLS BACK TO THE HELPER, for that request only. The
       * reader answers null on a missing/unreadable file or an entry shape newer than it knows, and
       * a slow screen is a far better outcome than a wrong or empty one. What falls back is logged
       * once per request, without pool contents.
       *
       * Writes stay on the helper entirely: this only reads.
       */
      const readLocally = async (provider: string) =>
        deps.readPool
          ? deps.readPool(scope, provider).catch(() => null)
          : deps.pool
              .homeFor(scope)
              .then((home) => readPoolFromHome(home, provider))
              .catch(() => null);
      const local = Object.fromEntries(
        await Promise.all(
          providerNames.map(
            async (provider) =>
              [provider, await readLocally(provider)] as const,
          ),
        ),
      );
      const unreadable = providerNames.filter(
        (provider) => local[provider] === null,
      );
      if (unreadable.length > 0) {
        console.warn(
          JSON.stringify({
            type: "model-accounts-pool-read-fallback",
            providers: unreadable,
            note: "The pool file was unreadable or in a shape this build does not know; that request used the Python helper.",
          }),
        );
      }
      /*
       * THE HELPER PATH KEEPS THE ROUND-2 RULE: `list-all` from two providers up, one `list` for a
       * single provider (measured: the batch call is slower there, because there is no import to
       * share). It is only reached when a file could not be read, which is the unusual case anyway.
       */
      const fromHelper = async (): Promise<Record<string, PoolResult>> => {
        if (providerNames.length > 1) {
          const batch = await deps.pool
            .invoke(scope, "all", "list-all", { providers: providerNames })
            .then(
              (answer) =>
                (answer as { pools: Record<string, PoolResult> }).pools,
            )
            .catch(() => null);
          if (batch) return batch;
        }
        return Object.fromEntries(
          await Promise.all(
            providerNames.map(
              async (provider) =>
                [
                  provider,
                  (await deps.pool.invoke(
                    scope,
                    provider,
                    "list",
                    {},
                  )) as PoolResult,
                ] as const,
            ),
          ),
        );
      };
      const loaded: Record<string, PoolResult> =
        unreadable.length === 0
          ? (local as Record<string, PoolResult>)
          : await fromHelper();
      for (const [provider, pool] of Object.entries(loaded)) {
        pools.set(provider, pool);
        /*
         * A row is the person's choice. Without one, the answer is null — including when the pool
         * says fill_first, because that is its default, not a decision. A non-default value that was
         * already in the pool before this table existed is kept: it was a decision, and turning it
         * into "not chosen" would change what the screen says about a working account.
         */
        strategies[provider] =
          chosen.get(provider) ??
          (pool.strategy === "fill_first"
            ? null
            : knownStrategy(pool.strategy));
        // A row whose pool entry is not listed is NOT deleted here. The pool can be empty for a reason
        // that is not the account's (its Hermes profile not mounted, the runtime not installed), and a
        // list must never remove a person's account. It is shown as needing attention (`invalid`, see
        // publicAccount) so the person can reconnect it or remove it on purpose.
        await syncPriorities(scope, provider, pool).catch(() => undefined);
      }
      const now = Date.now();
      const claudeSource = deps.claudeCode;
      const [claude, grok] = await Promise.all([
        claudeSource && (await claudeAllowed())
          ? claudeSource
              .list(c.var.actor.id)
              .then((answer) => answer.accounts)
              .catch(() => [])
          : Promise.resolve([]),
        deps.grokCode && !deps.company
          ? deps.grokCode
              .list(c.var.actor.id)
              .then((answer) => answer.accounts)
              .catch(() => [])
          : Promise.resolve([]),
      ]);
      return c.json({
        accounts: [
          ...listed.map((row) =>
            publicAccount(row, pools.get(row.provider) as PoolResult, now),
          ),
          ...claude.map((account, index) => ({
            id: `${CLAUDE_CODE_PREFIX}${account.id}`,
            provider: CLAUDE_CODE_PROVIDER,
            vendor: "anthropic",
            /*
             * THE ROW STILL NAMES ITSELF WITHOUT A LOGIN (#467). `email` is preserved by
             * `claude-code.ts`, so the label keeps the address instead of falling back to
             * "Claude, Claude 2, Claude 3" — three rows a person could not tell apart exactly when
             * they had to choose which one to reconnect.
             */
            label: account.email ?? account.label,
            kind: "subscription",
            priority: index + 1,
            // `reconnect` is the screen's own state for "connect this again"; `invalid` is a
            // credential the provider refused. Both read the same on the screen today.
            status: account.connected ? "ok" : "invalid",
            pausedUntil: null,
            pauseReason: null,
            pause: null,
            lastError: account.connected ? null : "not_logged_in",
            accountIdentifier: account.email,
            createdAt: account.createdAt,
            /*
             * The screen reads `needsReconnect` and the reason from here, so it can say what to do
             * without asking a second route, and without the account's words changing under it.
             */
            needsReconnect: account.needsReconnect,
            reconnectReason: account.reconnectReason,
          })),
          ...grok.map((account, index) => ({
            id: `${GROK_PREFIX}${account.id}`,
            provider: GROK_PROVIDER,
            vendor: "xai",
            label: account.email ?? account.label,
            kind: "subscription",
            priority: index + 1,
            status: account.connected ? "ok" : "invalid",
            pausedUntil: null,
            pauseReason: null,
            pause: null,
            lastError: account.connected ? null : "not_logged_in",
            accountIdentifier: account.email,
            createdAt: account.createdAt,
          })),
        ],
        strategies,
      });
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (
      !body ||
      typeof body.provider !== "string" ||
      !providerPattern.test(body.provider) ||
      !validLabel(body.label) ||
      typeof body.apiKey !== "string" ||
      !body.apiKey.trim() ||
      body.apiKey.length > 8192 ||
      !validLabel(body.label, body.apiKey)
    )
      return c.json(
        { error: "invalid_request", message: "Confira os dados informados." },
        400,
      );
    if (body.type !== "api_key")
      return c.json({ error: "account_type_unavailable" }, 422);
    /*
     * A key reconnect names the row it is replacing. The value is checked here, by shape, and
     * resolved through the store's scope below: an id from another person or another provider is
     * a 404 with nothing touched, never a transfer.
     */
    const replaces =
      body.replaces === undefined
        ? null
        : typeof body.replaces === "string" && idPattern.test(body.replaces)
          ? body.replaces
          : "invalid";
    if (replaces === "invalid")
      return c.json(
        { error: "invalid_request", message: "Confira os dados informados." },
        400,
      );
    const scope = scopeFor(c.var.actor.id);
    try {
      const existing = replaces ? await deps.store.get(scope, replaces) : null;
      if (
        replaces &&
        (!existing ||
          existing.provider !== body.provider ||
          existing.kind !== "api_key")
      )
        return c.json({ error: "not_found" }, 404);
      const supported = (await providers(scope)).some(
        (p) => p.keyProvider === body.provider && p.available,
      );
      if (!supported)
        return c.json(
          {
            error: "provider_unavailable",
            message: "Este provedor ainda não está disponível.",
          },
          422,
        );
      const validation = await validateAccountKey(
        body.provider,
        body.apiKey,
        deps.request,
      );
      if (validation === "invalid")
        return c.json(
          {
            error: "invalid_api_key",
            message: "A chave informada não é válida.",
          },
          400,
        );
      if (validation === "no_balance")
        return c.json(
          { error: "insufficient_quota", message: "A conta está sem saldo." },
          402,
        );
      if (validation !== "ok") return c.json(unavailable(), 502);
      const accountsBefore = (await deps.store.list(scope)).length;
      const result = (await deps.pool.invoke(scope, body.provider, "add", {
        apiKey: body.apiKey,
        label: body.label,
      })) as PoolResult;
      const entry = result.accounts.find(
        (item) => item.id === result.createdId,
      );
      if (!entry || !result.createdId) return c.json(unavailable(), 502);
      if (existing) {
        /*
         * The same row keeps its id, name and place. The new pool entry moves to the old
         * position before the old one goes, so the queue does not reorder around a reconnect.
         * A failed move or removal leaves the working new entry where the pool put it rather
         * than failing a reconnect whose key was already accepted.
         *
         * Both facts are read before the row is replaced: an implementation is free to hand back
         * the same object it stores, and it must not be the thing that erases the old entry's id.
         */
        const oldPoolEntryId = existing.poolEntryId;
        const oldPriority = existing.priority;
        const [updated] = await deps.store.replacePoolEntry(
          scope,
          existing.id,
          result.createdId,
        );
        if (!updated) {
          await deps.pool
            .invoke(scope, body.provider, "remove", {
              accountId: result.createdId,
            })
            .catch(() => undefined);
          return c.json(unavailable(), 502);
        }
        if (oldPoolEntryId !== result.createdId) {
          await deps.pool
            .invoke(scope, body.provider, "move", {
              accountId: result.createdId,
              priority: oldPriority,
            })
            .catch(() => undefined);
          await deps.pool
            .invoke(scope, body.provider, "remove", {
              accountId: oldPoolEntryId,
            })
            .catch(() => undefined);
        }
        /*
         * THE NEW CREDENTIAL MAY BE ANOTHER PLAN (#559). Its held usage and model list belong to
         * the login that was just replaced; forget them, and let the catalogue listeners drop the
         * actor's copy even though the number of accounts did not change.
         */
        await deps.store
          .clearQuota?.(scope, existing.id)
          .catch(() => undefined);
        forgetQuota(scope, existing.id);
        deps.onAccountsChanged?.(scope, accountsBefore, accountsBefore);
        const pool = (await deps.pool.invoke(
          scope,
          body.provider,
          "list",
          {},
        )) as PoolResult;
        await syncPriorities(scope, body.provider, pool);
        return c.json(
          { account: publicAccount(updated, pool, Date.now()) },
          200,
        );
      }
      let account: Awaited<ReturnType<ModelAccountStore["create"]>>;
      try {
        account = await deps.store.create(scope, {
          provider: body.provider,
          label: body.label,
          poolEntryId: result.createdId,
          priority: entry.priority,
        });
      } catch {
        await deps.pool
          .invoke(scope, body.provider, "remove", {
            accountId: result.createdId,
          })
          .catch(() => undefined);
        return c.json(unavailable(), 502);
      }
      await syncPriorities(scope, body.provider, result);
      deps.onAccountsChanged?.(scope, accountsBefore, accountsBefore + 1);
      return c.json(
        { account: publicAccount(account, result, Date.now()) },
        201,
      );
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  routes.delete("/:accountId", async (c) => {
    const id = c.req.param("accountId");
    if (id.startsWith(CLAUDE_CODE_PREFIX)) {
      const source = deps.claudeCode;
      if (!source || !(await claudeAllowed()))
        return c.json({ error: "not_found" }, 404);
      const removed = await source
        .remove(c.var.actor.id, id.slice(CLAUDE_CODE_PREFIX.length))
        .catch(() => false);
      return removed
        ? c.json({ deleted: true })
        : c.json({ error: "not_found" }, 404);
    }
    if (id.startsWith(GROK_PREFIX) && deps.grokCode && !deps.company) {
      const removed = await deps.grokCode
        .remove(c.var.actor.id, id.slice(GROK_PREFIX.length))
        .catch(() => false);
      return removed
        ? c.json({ deleted: true })
        : c.json({ error: "not_found" }, 404);
    }
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const scope = scopeFor(c.var.actor.id);
    try {
      const account = await deps.store.get(scope, id);
      if (!account) return c.json({ error: "not_found" }, 404);
      const accountsBefore = (await deps.store.list(scope)).length;
      let result: PoolResult;
      const removeOnce = async () =>
        (await deps.pool.invoke(scope, account.provider, "remove", {
          accountId: account.poolEntryId,
        })) as PoolResult;
      try {
        try {
          result = await removeOnce();
        } catch (first) {
          /*
           * ONE MORE TRY, AND A REASON IN THE LOG (#365). A removal of a ChatGPT plan failed for the
           * CEO with nothing logged: the pool's answer was swallowed. A timeout (a listing holding
           * the same credential store) is tried once more; every failure says its code.
           */
          console.info(
            JSON.stringify({
              type: "model-account-remove-failed",
              provider: account.provider,
              code:
                first instanceof Error && "code" in first
                  ? String((first as { code: unknown }).code)
                  : first instanceof Error
                    ? first.name
                    : "unknown",
            }),
          );
          if (
            !(first instanceof Error) ||
            (first as { code?: unknown }).code !== "hermes_timeout"
          )
            throw first;
          result = await removeOnce();
        }
      } catch {
        /*
         * HERMES ALREADY FORGOT IT. A row can outlive its pool entry: a removal interrupted after
         * the pool side, a profile that was never mounted, an upgrade. The pool's remove exits
         * non-zero for a missing account, and this route used to answer 502 for an entry that was
         * already gone, leaving the person with a row they could not remove. Read the pool once;
         * only when the entry is really absent do we treat the removal as done. A pool that cannot
         * be read stays a 502: deleting the row then would hide a working account.
         */
        let listed: PoolResult | null = null;
        try {
          listed = (await deps.pool.invoke(
            scope,
            account.provider,
            "list",
            {},
          )) as PoolResult;
        } catch {
          listed = null;
        }
        if (
          !listed ||
          listed.accounts.some((entry) => entry.id === account.poolEntryId)
        )
          return c.json(unavailable(), 502);
        result = listed;
      }
      // The pool entry is gone, so the account is gone for every purpose. If the metadata row
      // cannot be deleted now, the next list removes it (see the reconciliation in GET /): the
      // answer stays true instead of reporting a failure for a removal that already happened.
      await deps.store.remove(scope, id).catch(() => undefined);
      await syncPriorities(scope, account.provider, result).catch(
        () => undefined,
      );
      // Only the first or the last account changes where a Bot resolves; the caller reprovisions.
      deps.onAccountsChanged?.(scope, accountsBefore, accountsBefore - 1);
      return c.json({ deleted: true });
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  /**
   * Rename an account.
   *
   * THE NAME IS THE ONLY WAY TO TELL TWO ACCOUNTS OF ONE PROVIDER APART, which is why a person can
   * now give each one their own. The scope is the actor's, as everywhere on this router: the lookup
   * is `store.get(scope, id)`, so an account that belongs to somebody else is a 404 — not a 403 that
   * would confirm it exists.
   *
   * Nothing about the credential moves. This writes a label and answers with the account as the
   * screen already reads it; the pool entry, the key and the queue place are untouched.
   */
  routes.patch("/:accountId", async (c) => {
    const id = c.req.param("accountId");
    const body = (await c.req.json().catch(() => null)) as {
      label?: unknown;
    } | null;
    if (!idPattern.test(id) || !validLabel(body?.label))
      return c.json(
        { error: "invalid_request", message: "Confira o nome informado." },
        400,
      );
    const scope = scopeFor(c.var.actor.id);
    try {
      const account = await deps.store.get(scope, id);
      if (!account) return c.json({ error: "not_found" }, 404);
      await deps.store.rename(scope, id, body.label);
      const pool = (await deps.pool.invoke(
        scope,
        account.provider,
        "list",
        {},
      )) as PoolResult;
      const row = await deps.store.get(scope, id);
      return c.json({
        account: row ? publicAccount(row, pool, Date.now()) : null,
      });
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  routes.patch("/:accountId/priority", async (c) => {
    const id = c.req.param("accountId");
    const body = (await c.req.json().catch(() => null)) as {
      priority?: unknown;
    } | null;
    if (!Number.isSafeInteger(body?.priority) || Number(body?.priority) < 0)
      return c.json({ error: "invalid_request" }, 400);
    if (id.startsWith(CLAUDE_CODE_PREFIX)) {
      const source = deps.claudeCode;
      if (!source || !(await claudeAllowed()))
        return c.json({ error: "not_found" }, 404);
      const claudeId = id.slice(CLAUDE_CODE_PREFIX.length);
      if (!source.reorder) {
        return c.json(
          {
            error: "not_supported",
            message: "Esta fonte de conta não suporta alterar a prioridade.",
          },
          501,
        );
      }
      const ok = await source
        .reorder(c.var.actor.id, claudeId, Number(body?.priority))
        .catch(() => false);
      if (!ok) return c.json({ error: "not_found" }, 404);
      source.invalidateList?.(c.var.actor.id);
      return c.json({
        account: {
          id,
          provider: CLAUDE_CODE_PROVIDER,
          priority: Number(body?.priority),
        },
      });
    }
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const scope = scopeFor(c.var.actor.id);
    try {
      const account = await deps.store.get(scope, id);
      if (!account) return c.json({ error: "not_found" }, 404);
      const result = (await deps.pool.invoke(scope, account.provider, "move", {
        accountId: account.poolEntryId,
        priority: body?.priority,
      })) as PoolResult;
      await syncPriorities(scope, account.provider, result);
      const row = await deps.store.get(scope, id);
      return c.json({
        account: row ? publicAccount(row, result, Date.now()) : null,
      });
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  /**
   * Turn an account off or back on without deleting its row or credential (#715).
   * Disabled accounts stay in the list and are skipped during routing and rotation.
   */
  routes.patch("/:accountId/enabled", async (c) => {
    const id = c.req.param("accountId");
    const body = (await c.req.json().catch(() => null)) as {
      enabled?: unknown;
    } | null;
    if (typeof body?.enabled !== "boolean")
      return c.json({ error: "invalid_request" }, 400);
    if (id.startsWith(CLAUDE_CODE_PREFIX)) {
      const source = deps.claudeCode;
      if (!source || !(await claudeAllowed()))
        return c.json({ error: "not_found" }, 404);
      const claudeId = id.slice(CLAUDE_CODE_PREFIX.length);
      if (!source.setEnabled) {
        return c.json(
          {
            error: "not_supported",
            message:
              "Esta fonte de conta não suporta ativar ou desativar contas.",
          },
          501,
        );
      }
      const ok = await source
        .setEnabled(c.var.actor.id, claudeId, body.enabled)
        .catch(() => false);
      if (!ok) return c.json({ error: "not_found" }, 404);
      source.invalidateList?.(c.var.actor.id);
      return c.json({
        account: { id, provider: CLAUDE_CODE_PROVIDER, enabled: body.enabled },
      });
    }
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const scope = scopeFor(c.var.actor.id);
    try {
      const existing = await deps.store.get(scope, id);
      if (!existing) return c.json({ error: "not_found" }, 404);
      const updated = await deps.store.setEnabled(scope, id, body.enabled);
      if (!updated) return c.json({ error: "not_found" }, 404);
      const count = (await deps.store.list(scope)).length;
      deps.onAccountsChanged?.(scope, count, count);
      const pool = (await deps.pool
        .invoke(scope, existing.provider, "list", {})
        .catch(() => ({
          accounts: [],
          strategy: "fill_first",
          createdId: null,
        }))) as PoolResult;
      return c.json({ account: publicAccount(updated, pool, Date.now()) });
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  routes.put("/strategy", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      provider?: unknown;
      strategy?: unknown;
    } | null;
    const strategy = body?.strategy;
    if (
      typeof body?.provider !== "string" ||
      !providerPattern.test(body.provider) ||
      typeof strategy !== "string" ||
      !ACCOUNT_STRATEGIES.includes(strategy as AccountStrategy)
    )
      return c.json({ error: "invalid_request" }, 400);
    const scope = scopeFor(c.var.actor.id);
    try {
      // A strategy belongs to a pool; a vendor's key pool and its subscription pool both qualify.
      const poolKnown = (await providers(scope)).some(
        (p) =>
          (p.keyProvider === body.provider && p.available) ||
          p.subscriptionProvider === body.provider,
      );
      if (!poolKnown) return c.json({ error: "provider_unavailable" }, 422);
      const result = (await deps.pool.invoke(scope, body.provider, "strategy", {
        strategy,
      })) as PoolResult;
      // The pool was told first: a choice the runtime did not accept must not appear as saved.
      await deps.store.setStrategy(
        scope,
        body.provider,
        strategy as AccountStrategy,
      );
      return c.json({ provider: body.provider, strategy: result.strategy });
    } catch {
      return c.json(unavailable(), 502);
    }
  });
  // Subscription logins. One active login per owner; the result is persisted as a subscription row.
  const logins = createLoginRegistry<Scope>({
    spawn: (scope, provider, label, options) =>
      deps.pool.spawnLogin(scope, provider, label, options?.mode),
    ownerOf: (scope) =>
      scope.kind === "company" ? "company" : `person:${scope.userId}`,
    onDone: async (session: LoginSession<Scope>) => {
      const { scope, provider, label } = session;
      const createdId = session.createdId ?? "";
      try {
        const pool = (await deps.pool.invoke(
          scope,
          provider,
          "list",
          {},
        )) as PoolResult;
        const entry = pool.accounts.find((item) => item.id === createdId);
        if (!entry) throw new Error("account_not_in_pool");
        /*
         * The same plan authorized again (same provider, same e-mail) is the account the person
         * already has, not a second one (CEO, 14/11). Its row keeps its name and place; it now
         * reads the fresh credential, and the old pool entry goes.
         */
        const accounts = await deps.store.list(scope);
        const same = sameAccount(accounts, provider, session.identifier);
        if (same) {
          await deps.store.replacePoolEntry(scope, same.id, createdId);
          await deps.store.clearQuota?.(scope, same.id).catch(() => undefined);
          forgetQuota(scope, same.id);
          deps.onAccountsChanged?.(scope, accounts.length, accounts.length);
          if (same.poolEntryId && same.poolEntryId !== createdId)
            await deps.pool
              .invoke(scope, provider, "remove", {
                accountId: same.poolEntryId,
              })
              .catch(() => undefined);
          session.accountId = same.id;
          session.reconnected = true;
          await syncPriorities(
            scope,
            provider,
            (await deps.pool.invoke(scope, provider, "list", {})) as PoolResult,
          ).catch(() => undefined);
          return;
        }
        const row = await deps.store.create(scope, {
          provider,
          label,
          poolEntryId: createdId,
          priority: entry.priority,
          kind: "subscription",
          accountIdentifier: session.identifier,
        });
        session.accountId = row.id;
        await syncPriorities(scope, provider, pool);
        deps.onAccountsChanged?.(scope, accounts.length, accounts.length + 1);
      } catch (error) {
        // Never leave a pool entry without its metadata row: take the entry back out.
        await deps.pool
          .invoke(scope, provider, "remove", { accountId: createdId })
          .catch(() => undefined);
        throw error;
      }
    },
  });
  const publicLogin = (session: LoginSession<Scope>) => ({
    id: session.id,
    provider: session.provider,
    label: session.label,
    status: session.status,
    url: session.url,
    code: session.code,
    /** Loopback port for Mac Desktop browser-callback login (e.g. 1455 for ChatGPT, #809). */
    callbackPort: session.callbackPort ?? null,
    /** True while the provider's page is open and the person will paste a code back. */
    awaitingCode: session.status === "authorize" && !session.callbackPort,
    expiresAt: new Date(session.expiresAt).toISOString(),
    error: session.error,
    /** The plan was one the person already had: that account was refreshed, none was added. */
    reconnected: session.reconnected === true,
  });
  routes.post("/subscriptions", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const rawMode = body?.mode;
    const mode =
      rawMode === undefined || rawMode === "default"
        ? "default"
        : rawMode === "callback"
          ? "callback"
          : null;
    if (
      !body ||
      typeof body.provider !== "string" ||
      !providerPattern.test(body.provider) ||
      !validLabel(body.label) ||
      mode === null ||
      (mode === "callback" && body.provider !== "openai-codex")
    )
      return c.json(
        { error: "invalid_request", message: "Confira os dados informados." },
        400,
      );
    if (!supportsSubscriptionLogin(body.provider))
      return c.json(
        {
          error: "subscription_unavailable",
          message:
            "Este provedor não tem login por assinatura nesta plataforma.",
        },
        422,
      );
    try {
      const session = await logins.start(
        scopeFor(c.var.actor.id),
        body.provider,
        body.label,
        mode === "callback" ? { mode: "callback" } : undefined,
      );
      return c.json({ login: publicLogin(session) }, 202);
    } catch (error) {
      if (error instanceof LoginError && error.code === "login_in_progress")
        return c.json(
          {
            error: "login_in_progress",
            message: "Já há um login em andamento. Conclua ou cancele.",
          },
          409,
        );
      return c.json(
        {
          error: "login_failed",
          message: "Não foi possível iniciar o login. Tente de novo.",
        },
        502,
      );
    }
  });
  routes.get("/subscriptions/:loginId", async (c) => {
    const id = c.req.param("loginId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const scope = scopeFor(c.var.actor.id);
    const session = logins.get(scope, id);
    if (!session) return c.json({ error: "not_found" }, 404);
    let account: ReturnType<typeof publicAccount> | null = null;
    if (session.accountId) {
      const row = await deps.store.get(scope, session.accountId);
      if (row) {
        const pool = (await deps.pool.invoke(
          scope,
          row.provider,
          "list",
          {},
        )) as PoolResult;
        account = publicAccount(row, pool, Date.now());
      }
    }
    return c.json({ login: { ...publicLogin(session), account } });
  });
  /**
   * The code the person pasted from the provider's page. Claude's flow is the only one that asks:
   * the helper holds the PKCE verifier and checks the state itself, so a wrong or replayed code is
   * refused there and surfaces as `failed`, never as an accepted login.
   */
  routes.post("/subscriptions/:loginId/code", async (c) => {
    const id = c.req.param("loginId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    // The Claude page shows `<code>#<state>`; both parts are short and neither may hold a newline.
    if (!code || code.length > 4096 || /[\r\n]/.test(code))
      return c.json(
        {
          error: "invalid_request",
          message: "Cole o código que apareceu na página.",
        },
        400,
      );
    const accepted = logins.submitCode(scopeFor(c.var.actor.id), id, code);
    if (!accepted)
      return c.json(
        {
          error: "not_awaiting_code",
          message: "Este login não está esperando um código. Comece de novo.",
        },
        409,
      );
    return c.json({ submitted: true }, 202);
  });
  /**
   * Single-use loopback callback relay from the Mac Desktop shell to the ChatGPT PKCE helper (#809).
   * Never logs or echoes `code` or `state`.
   */
  routes.post("/subscriptions/:loginId/callback", async (c) => {
    const id = c.req.param("loginId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const body = (await c.req.json().catch(() => null)) as {
      path?: unknown;
      query?: unknown;
    } | null;
    const query = typeof body?.query === "string" ? body.query : "";
    const path = typeof body?.path === "string" ? body.path : undefined;
    if (
      !query ||
      query.length > 8192 ||
      /[\r\n]/.test(query) ||
      (path !== undefined && (path.length > 256 || /[\r\n]/.test(path)))
    ) {
      return c.json({ error: "invalid_request" }, 400);
    }
    const result = logins.submitCallback(scopeFor(c.var.actor.id), id, {
      path,
      query,
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ relayed: true }, 202);
  });
  routes.delete("/subscriptions/:loginId", (c) => {
    const id = c.req.param("loginId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    return logins.cancel(scopeFor(c.var.actor.id), id)
      ? c.json({ cancelled: true })
      : c.json({ error: "not_found" }, 404);
  });
  // Plan quota: one read per account at most every minute (see quota.ts). The read happens in the
  // account's own profile; the platform stores only the windows, never a credential.
  const quotaView = (row: ModelAccountRow): PlanQuotaEntry => {
    const snapshot = (row.quotaSnapshot as QuotaSnapshot | null) ?? null;
    const view = planQuotaFor([
      {
        id: row.id,
        provider: row.provider,
        vendor: vendorOf(row.provider),
        label: row.label,
        quotaSnapshot: snapshot,
        quotaFetchedAt: row.quotaFetchedAt
          ? new Date(row.quotaFetchedAt).toISOString()
          : null,
      },
    ]);
    return view[0] as PlanQuotaEntry;
  };
  /*
   * ANSWER FROM THE LAST READING, REFRESH BEHIND IT (#436).
   *
   * This used to start a process in the account's folders and wait for it, 12.3 s in production per
   * account — long enough for Bun's idle timeout to close the connection and for Caddy to report a
   * 502 while the server finished successfully into a socket nobody was reading. The reading is of
   * plan windows, which move on the order of minutes; the screen already accepted a five-minute-old
   * snapshot. So: a held reading is answered at once (with `fetchedAt` and `stale`), a refresh starts
   * in the background, and with nothing held the answer says `pending` instead of waiting.
   *
   * `refreshed` stays in the body for the clients that read it; it now means "this is a fresh
   * answer", not "a provider was just asked".
   */
  /**
   * One account's plan quota, read behind the answer and stored for the next screen (#559).
   *
   * Single-flight per account: the screen polls while it waits, and four polls must not start four
   * Python processes. The read has its own cap so one provider that never answers is recorded as
   * `read_timeout` for that account alone; the other accounts keep their own readings.
   */
  function refreshQuota(scope: Scope, account: ModelAccountRow): Promise<void> {
    const key = quotaKey(scope, account.id);
    const running = quotaReads.get(key);
    if (running) return running;
    const generation = quotaGenerations.get(key) ?? 0;
    const current = () => (quotaGenerations.get(key) ?? 0) === generation;
    const task = (async () => {
      const read = deps.pool
        .readAccountUsage(scope, account.provider, account.poolEntryId)
        .catch(() => null);
      const first = await Promise.race([
        read,
        Bun.sleep(quotaAccountTimeoutMs).then(() => undefined),
      ]);
      const nowIso = new Date().toISOString();
      const snapshot: QuotaSnapshot = (first
        ? parseQuotaLine(first, nowIso)
        : null) ?? {
        provider: account.provider,
        plan: null,
        source: "",
        fetchedAt: nowIso,
        windows: [],
        unavailableReason:
          first === undefined ? "read_timeout" : "helper_failed",
      };
      if (snapshot.unavailableReason)
        console.error(
          JSON.stringify({
            type: "model-account-quota-unavailable",
            provider: account.provider,
            code: snapshot.unavailableReason,
          }),
        );
      if (current())
        await deps.store.setQuota(scope, account.id, {
          snapshot: snapshot as unknown as Record<string, unknown>,
          fetchedAt: new Date(snapshot.fetchedAt),
        });
      /*
       * KEEP THE READ ALIVE AFTER THE ANSWER (#559). A provider that crossed the cap is recorded
       * as `read_timeout` at once, but the process is not abandoned: its answer replaces the
       * timeout if it arrives, and the single-flight entry keeps the polling screen from starting
       * a second helper while the first one is still running.
       */
      if (first === undefined) {
        const late = await read;
        const parsed = late
          ? parseQuotaLine(late, new Date().toISOString())
          : null;
        if (parsed && current())
          await deps.store.setQuota(scope, account.id, {
            snapshot: parsed as unknown as Record<string, unknown>,
            fetchedAt: new Date(parsed.fetchedAt),
          });
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        if (quotaReads.get(key) === task) quotaReads.delete(key);
      });
    quotaReads.set(key, task);
    return task;
  }

  /** A reconnected account's new credential may answer for another plan; forget the read in flight. */
  function forgetQuota(scope: Scope, id: string): void {
    const key = quotaKey(scope, id);
    quotaReads.delete(key);
    quotaGenerations.set(key, (quotaGenerations.get(key) ?? 0) + 1);
  }

  const quotaAnswer = (
    c: { json: (body: unknown) => Response },
    id: string,
    provider: string,
    reading: {
      usage: CachedUsage | null;
      fetchedAt: string | null;
      stale: boolean;
    },
  ) =>
    c.json({
      refreshed: true,
      quota: {
        accountId: id,
        provider,
        plan: reading.usage?.plan ?? null,
        windows: reading.usage?.windows ?? [],
        fetchedAt: reading.fetchedAt,
        stale: reading.stale,
        /*
         * NEVER AN EMPTY ANSWER, AND NEVER A SENTENCE (#467). The screen discards a non-ok answer
         * without showing anything, so a refused or panel-less read looked like a dead button; the
         * code is what lets it draw the row's own words, in the person's language. `not_read_yet`
         * only while the first reading is on its way.
         */
        unavailableReason: reading.usage
          ? reading.usage.unavailableReason
          : "not_read_yet",
        /** The screen shows "Precisa reconectar" and offers the login for exactly these codes. */
        needsReconnect: reading.usage?.needsReconnect === true,
      },
    });

  routes.post("/:accountId/quota", async (c) => {
    const id = c.req.param("accountId");
    if (id.startsWith(CLAUDE_CODE_PREFIX)) {
      const source = deps.claudeCode;
      if (!source || !(await claudeAllowed()))
        return c.json({ error: "not_found" }, 404);
      // Read through Hermes inside that account's own folders, never as a token (claude-code.ts).
      const accountId = id.slice(CLAUDE_CODE_PREFIX.length);
      if (deps.claudeUsage) {
        /*
         * The account has to exist before an id is answered for: `peek` would start a read for
         * anything, and a made-up id must stay a 404. Use `hasAccount` when available so a cold
         * list cache never blocks quota reads on a CLI status spawn (#757 / #436).
         */
        const exists = source.hasAccount
          ? await source
              .hasAccount(c.var.actor.id, accountId)
              .catch(() => false)
          : await source
              .list(c.var.actor.id)
              .then((answer) =>
                answer.accounts.some((account) => account.id === accountId),
              )
              .catch(() => false);
        if (!exists) return c.json({ error: "not_found" }, 404);
        /*
         * "ATUALIZAR USO" READS AGAIN (#467). The button did nothing because `peek` answers the held
         * reading and only refreshes in the background, so a person pressing it saw the same numbers
         * — or nothing at all on an account that had never been read. `?fresh=1` waits for the read
         * (it is bounded by the source's own timeout) and answers it.
         */
        if (c.req.query("fresh") === "1") {
          // Under the server's 30 s idle limit: past it the connection closes and the button reads
          // as broken. What is held is answered, marked stale, and the screen asks again.
          await Promise.race([
            deps.claudeUsage.load(c.var.actor.id, accountId).catch(() => {}),
            Bun.sleep(FRESH_USAGE_MS),
          ]);
          return quotaAnswer(
            c,
            id,
            CLAUDE_CODE_PROVIDER,
            deps.claudeUsage.held(c.var.actor.id, accountId),
          );
        }
        return quotaAnswer(
          c,
          id,
          CLAUDE_CODE_PROVIDER,
          deps.claudeUsage.peek(c.var.actor.id, accountId),
        );
      }
      const usage = await source
        .usage(c.var.actor.id, accountId)
        .catch(() => null);
      if (!usage) return c.json({ error: "not_found" }, 404);
      return quotaAnswer(c, id, CLAUDE_CODE_PROVIDER, {
        usage,
        fetchedAt: new Date().toISOString(),
        stale: false,
      });
    }
    if (id.startsWith(GROK_PREFIX) && deps.grokCode && !deps.company) {
      // Read from the CLI's own `x.ai/billing` over ACP; never its private HTTP endpoints.
      const accountId = id.slice(GROK_PREFIX.length);
      if (deps.grokUsage) {
        const exists = deps.grokCode.hasAccount
          ? await deps.grokCode
              .hasAccount(c.var.actor.id, accountId)
              .catch(() => false)
          : await deps.grokCode
              .list(c.var.actor.id)
              .then((answer) =>
                answer.accounts.some((account) => account.id === accountId),
              )
              .catch(() => false);
        if (!exists) return c.json({ error: "not_found" }, 404);
        return quotaAnswer(
          c,
          id,
          GROK_PROVIDER,
          deps.grokUsage.peek(c.var.actor.id, accountId),
        );
      }
      const usage = await deps.grokCode
        .usage(c.var.actor.id, accountId)
        .catch(() => null);
      if (!usage) return c.json({ error: "not_found" }, 404);
      return quotaAnswer(c, id, GROK_PROVIDER, {
        usage,
        fetchedAt: new Date().toISOString(),
        stale: false,
      });
    }
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const scope = scopeFor(c.var.actor.id);
    const account = await deps.store.get(scope, id);
    if (!account) return c.json({ error: "not_found" }, 404);
    if (!supportsPlanQuota(account.provider))
      return c.json(
        {
          error: "quota_unavailable",
          message: "Este provedor não informa cota do plano.",
        },
        422,
      );
    const last = account.quotaFetchedAt
      ? new Date(account.quotaFetchedAt).toISOString()
      : null;
    /*
     * A FAILED READ IS NOT FRESH. The minute window exists to spare the provider, not to keep a
     * 403 in front of the person: only a snapshot that actually answered may be served from the
     * window; a failure is retried.
     */
    const stored = (account.quotaSnapshot as QuotaSnapshot | null) ?? null;
    if (!stored?.unavailableReason && quotaIsFresh(last, Date.now()))
      return c.json({ refreshed: false, quota: quotaView(account) });
    const refresh = refreshQuota(scope, account);
    /*
     * THE REQUEST DOES NOT WAIT FOR THE PROVIDER (#559). A first reading gets a short grace so a
     * normal provider still fills the popover on the same request; past it the answer says
     * `not_read_yet` and the refresh continues behind it. A held answer is served at once, and
     * "Refresh usage" (`fresh=1`) waits for this account's own cap, never for another account.
     */
    const wait =
      c.req.query("fresh") === "1"
        ? quotaAccountTimeoutMs
        : stored && !stored.unavailableReason
          ? 0
          : quotaWaitMs;
    const done =
      wait === 0
        ? false
        : await Promise.race([
            refresh.then(() => true),
            Bun.sleep(wait).then(() => false),
          ]);
    const updated = (await deps.store.get(scope, id)) ?? account;
    return c.json({ refreshed: done, quota: quotaView(updated) });
  });
  return routes;
}

/** The account a plan login belongs to when it is one the person already has: same provider, same e-mail. */
export function sameAccount<
  T extends {
    id: string;
    provider: string;
    kind: string;
    poolEntryId: string;
    accountIdentifier?: string | null;
  },
>(
  rows: readonly T[],
  provider: string,
  identifier: string | null | undefined,
): T | null {
  const wanted = identifier?.trim().toLowerCase();
  if (!wanted) return null;
  return (
    rows.find(
      (row) =>
        row.provider === provider &&
        row.kind === "subscription" &&
        row.accountIdentifier?.trim().toLowerCase() === wanted,
    ) ?? null
  );
}

/** The plan quota of a scope's accounts, for the usage screens (fed to /api/usage/me and admin). */
export function planQuotaRows(
  rows: Array<
    ModelAccountRow & { quotaSnapshot: unknown; quotaFetchedAt: Date | null }
  >,
): PlanQuotaEntry[] {
  return planQuotaFor(
    rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      vendor: vendorOf(row.provider),
      label: row.label,
      quotaSnapshot: (row.quotaSnapshot as QuotaSnapshot | null) ?? null,
      quotaFetchedAt: row.quotaFetchedAt
        ? new Date(row.quotaFetchedAt).toISOString()
        : null,
    })),
  );
}
