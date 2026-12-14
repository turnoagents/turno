import {
  type Capability,
  chatModelIds,
  contextBudget,
  displayLabel,
  type ModelOption,
  modelVendor,
  parseClientListing,
  parseListing,
} from "../model-catalogue";
import { onModelRejected } from "../model-rejection";
import type { Scope } from "./pool";
import { PROXY_UPSTREAMS } from "./profile-proxy";
import { proxyApiFor } from "./provider-routes";
import {
  accountStatus,
  modelRefusedForAccount,
  type PoolEntryState,
} from "./status";
import type { ModelAccountStore } from "./store";
import { vendorOf } from "./vendors";

type AccountRow = Awaited<ReturnType<ModelAccountStore["list"]>>[number];

export type AccountModelOption = ModelOption & {
  /** The account vendor that groups this model in the picker (`openai`, `xai`, `minimax`…). */
  provider: string;
  account: {
    id: string;
    label: string;
    via: "subscription" | "key";
  };
};

/** Providers whose `/models` the profile proxy can reach. Others stay in the account screen. */
const LISTABLE = new Set(Object.keys(PROXY_UPSTREAMS));

/**
 * Whether a built-in Bot's run can drive an account's provider. The proxy serves every pool provider
 * whose API shape the run knows (`provider-routes.ts`); a provider outside it can still be listed
 * for the admin allowlist and used by a Hermes agent, but offering it in the picker would promise a
 * run the proxy cannot make.
 */
export function runnablePoolProvider(poolProvider: string): boolean {
  return proxyApiFor(poolProvider) !== undefined;
}

const CURRENT_LINE_SECONDS = 120 * 24 * 60 * 60;
const DEFAULT_REFRESH_MS = 6 * 60 * 60_000;
/**
 * How long one account's listing is served without asking the provider again (#559).
 *
 * Short on purpose: the first screen after a restart used to wait for every account in turn. A
 * minute is the window the person perceives as "the list I just saw"; past it the last answer is
 * still served while this same account refreshes behind the screen.
 */
const DEFAULT_FRESH_MS = 60_000;
/**
 * How long a caller waits for an account that has never been listed (#559).
 *
 * The provider itself may take 15 s. One account that is slow must not hold the picker or the
 * onboarding for that long: the request answers without it, the refresh keeps running, and the
 * next screen (or the background timer) fills it in. Two seconds carries the common providers and
 * leaves a visibly slow one out of the first answer only.
 */
const DEFAULT_LISTING_WAIT_MS = 2_000;
/**
 * The Codex client version a ChatGPT plan's `/models` is asked as. Its backend refuses the listing
 * without one (404) and holds back a model from a client older than the model's own minimum, so this
 * follows the latest Codex release; `OPENBOT_CODEX_CLIENT_VERSION` moves it without a rebuild. The
 * proxy fills the same version in for callers that do not name one.
 */
const CODEX_CLIENT_VERSION =
  (process.env.OPENBOT_CODEX_CLIENT_VERSION ?? "").trim() || "0.167.0";

export type AccountCatalogueDeps = {
  store: ModelAccountStore;
  /** The scope's profile proxy, already started, with its token. */
  proxyFor: (scope: Scope) => Promise<{
    token: string;
    baseUrlFor: (provider: string) => string;
  }>;
  /** models.dev data the installation catalogue already holds, for the same efforts and labels. */
  capabilitiesFor: (vendor: string, id: string) => Capability | undefined;
  fetch?: typeof fetch;
  now?: () => number;
  refreshMs?: number;
  /** How long a held listing is fresh; past it it is served and refreshed behind the caller. */
  freshMs?: number;
  /** How long a first-ever listing may hold a caller before it answers without that account. */
  listingWaitMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
  companyAllowed?: () => Promise<boolean>;
  /**
   * The live pool, asked for the same entry status the My AI accounts screen reads. A row can
   * outlive its vault entry (the container restarted before the vault was a volume), and that
   * shows up here as no entry at all. Without a pool (unit tests that only exercise listings) the
   * rows are trusted; the deployment always passes one.
   */
  pool?: {
    invoke(
      scope: Scope,
      provider: string,
      operation: "list",
      body: object,
    ): Promise<unknown>;
  };
};

/** The providers whose listing has the `?view=client` form. */
const COMMANDCODE_PROVIDERS: ReadonlySet<string> = new Set([
  "commandcode",
  "commandcode-anthropic",
]);

type CachedListing = {
  models: AccountModelOption[];
  at: number;
  /** How long the provider says this answer stays good, when it says (CommandCode, #393). */
  ttl?: number;
};

function scopeKey(scope: Scope): string {
  return scope.kind === "company" ? "company" : `person:${scope.userId}`;
}

/**
 * The ids a model's levels can be borrowed from when models.dev lacks it, closest first: the id
 * without a speed or preview suffix (`-fast`, `-ultrafast`, `-exp`), then the same two with the
 * minor version dropped (`v4.1-flash` → `v4-flash`). Never the id itself.
 */
function siblingIds(bare: string): string[] {
  const stripped = bare.replace(/(?:-(?:vision|fast|ultrafast|exp))+$/i, "");
  const lowered = (id: string) => id.replace(/(\d+)\.\d+/, "$1");
  const out = [stripped, lowered(bare), lowered(stripped)];
  return [...new Set(out)].filter((id) => id !== bare);
}

/**
 * The models of each connected account, listed from the provider through the profile proxy.
 *
 * One request per account, pinned by the pool entry id (`?account=`), so two OpenAI accounts do not
 * collapse into the first one's list. The profile proxy attaches the credential; neither the key
 * nor the token ever reaches this module or a response. A listing that fails keeps the last good
 * answer; an account with no answer contributes no models and stays visible on the account screen.
 */
export function createAccountModelCatalogue(deps: AccountCatalogueDeps) {
  const request = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const refreshMs = deps.refreshMs ?? DEFAULT_REFRESH_MS;
  const freshMs = deps.freshMs ?? DEFAULT_FRESH_MS;
  const listingWaitMs = deps.listingWaitMs ?? DEFAULT_LISTING_WAIT_MS;
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const log =
    deps.log ??
    ((line: string) => {
      console.warn(line);
    });

  const cache = new Map<string, CachedListing>();
  const inFlight = new Map<string, Promise<void>>();
  /** Bumped when an account changes; a read that started before it must not fill the cache back. */
  const forgotten = new Map<string, number>();

  /** The first of a promise and a clock; the promise keeps running after the clock wins. */
  async function atMost<T>(
    promise: Promise<T>,
    ms: number,
  ): Promise<T | undefined> {
    return await Promise.race([promise, Bun.sleep(ms).then(() => undefined)]);
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe: (() => void) | undefined;

  async function listAccounts(scope: Scope): Promise<AccountRow[]> {
    return deps.store.list(scope);
  }

  /**
   * Which pool entries can run, kept for a few seconds.
   *
   * The screen asks the pool once per provider when it loads. A conversation asks the catalogue
   * more often than that, and spawning Hermes on every model read would add its latency to every
   * turn. Ten seconds is short enough that an account which just disappeared stops being routed,
   * and long enough that the read before a `choose` pays for it once.
   */
  const RUNNABLE_TTL_MS = 10_000;
  const runnableCache = new Map<
    string,
    { at: number; ids: ReadonlySet<string> }
  >();

  /**
   * The pool entry ids whose status is `ok` or `paused` (see `accountStatus`), or null when the
   * pool could not be asked. A null keeps the account: a transient failure must not turn a working
   * model into "nothing to run", and the run's own error stays the honest one.
   */
  async function runnableEntryIds(
    scope: Scope,
    provider: string,
  ): Promise<ReadonlySet<string> | null> {
    if (!deps.pool) return null;
    const key = `${scopeKey(scope)}:${provider}`;
    const cached = runnableCache.get(key);
    if (cached && now() - cached.at < RUNNABLE_TTL_MS) return cached.ids;

    let listing: { accounts?: Array<PoolEntryState & { id: string }> };
    try {
      listing = (await deps.pool.invoke(scope, provider, "list", {})) as {
        accounts?: Array<PoolEntryState & { id: string }>;
      };
    } catch {
      return null;
    }
    const ids = new Set(
      (listing.accounts ?? [])
        .filter((entry) => {
          const status = accountStatus(entry, now()).status;
          return status === "ok" || status === "paused";
        })
        .map((entry) => entry.id),
    );
    runnableCache.set(key, { at: now(), ids });
    return ids;
  }

  /**
   * The accounts whose pool entry still exists and can run. Rows are checked against the pool by
   * `poolEntryId`, not by label or provider: a person can have two plans of one provider, and only
   * the missing one is gone.
   */
  async function runnableAccounts(
    scope: Scope,
    accounts: AccountRow[],
  ): Promise<AccountRow[]> {
    /*
     * AN ACCOUNT SWITCHED OFF IS NOT ROUTED (#715). `enabled: false` keeps the row and its
     * credential so the person can turn it back on with one click; the pool may still list it, so
     * the filter has to be here, on the rows the catalogue and the reserve choice read.
     */
    const enabled = accounts.filter((account) => account.enabled !== false);
    if (!deps.pool || enabled.length === 0) return enabled;
    const byProvider = new Map<string, AccountRow[]>();
    for (const account of enabled) {
      const rows = byProvider.get(account.provider);
      if (rows) rows.push(account);
      else byProvider.set(account.provider, [account]);
    }
    const keep = new Set<string>();
    await Promise.all(
      [...byProvider].map(async ([provider, rows]) => {
        const ids = await runnableEntryIds(scope, provider);
        if (!ids) {
          for (const row of rows) keep.add(row.id);
          return;
        }
        for (const row of rows)
          if (row.poolEntryId && ids.has(row.poolEntryId)) keep.add(row.id);
      }),
    );
    return enabled.filter((account) => keep.has(account.id));
  }

  function enrich(
    account: AccountRow,
    raw: ReturnType<typeof parseListing>[number],
    newest: number,
  ): AccountModelOption | null {
    const bare = raw.id.split("/").at(-1) ?? raw.id;
    const groupProvider = vendorOf(account.provider);
    const brand = modelVendor(raw.id) ?? groupProvider;
    const commandCodeDeepSeek =
      account.provider === "commandcode" &&
      raw.id.toLowerCase().startsWith("deepseek/");
    /*
     * CommandCode's `deepseek/` prefix is the route, not another model: the efforts are the native
     * DeepSeek ones, looked up by the id without the prefix (`import/models.ts` normalizes the same
     * way). models.dev keys DeepSeek under its own vendor, and a deployment can also name it.
     */
    const knownVendor = commandCodeDeepSeek ? "deepseek" : brand;
    const known = deps.capabilitiesFor(knownVendor, bare);
    /*
     * models.dev trails the providers: it lists `deepseek-v4-flash` (low, high, max) but not yet
     * `deepseek-v4.1-flash`, and the picker showed Max alone for it (#393). A model models.dev does
     * not know takes the levels of its closest sibling of the same maker; see `siblingIds`.
     */
    const inherited =
      (raw.efforts ?? known?.efforts)
        ? undefined
        : siblingIds(bare)
            .map((id) => deps.capabilitiesFor(knownVendor, id)?.efforts)
            .find((levels) => levels && levels.length > 0);
    /*
     * THE PUBLIC API'S LISTING IS NOT THE PLAN'S (`SCRUM` 14/11, #90 item 2).
     *
     * `api.openai.com/v1/models` lists everything the platform has — embeddings, TTS, images — so
     * `chatModelIds(…, { officialOpenAI: true })` narrows it to the ones a Bot can answer on, and
     * that narrowing excludes anything named `…codex…` because on the public API those are a
     * separate coding harness.
     *
     * The CHATGPT SUBSCRIPTION backend is the opposite case: `chatgpt.com/backend-api/codex/models`
     * already answers with the models that plan may answer on, and they are very largely the codex
     * family. Applying the public API's allowlist to it removed every model the plan exists for, so
     * the catalogue came back with the installation's single default and the picker refused to open
     * — the exact thing the CEO saw with a connected plan. The plan's listing is taken as it comes;
     * `NEVER_CHAT` still applies, so embeddings and audio are still refused for it.
     */
    const officialOpenAI = account.provider === "openai-api";
    if (
      raw.retired ||
      raw.chat === false ||
      known?.tools === false ||
      known?.text === false ||
      chatModelIds([raw.id], { officialOpenAI }).length === 0
    ) {
      return null;
    }
    const created = raw.created || known?.released || 0;
    const recent = created > 0 && newest - created <= CURRENT_LINE_SECONDS;
    /*
     * WHERE THE LEVELS COME FROM (#393), in this order and no other: the listing's own (CommandCode's
     * client view, a Codex plan's `supported_reasoning_levels`), then models.dev for the model's
     * maker, then a sibling's. With none of them the model has no thinking column: no list is
     * written down here, because a guessed level is one the provider may refuse.
     */
    const efforts = raw.authoritative
      ? raw.efforts
      : (raw.efforts ?? known?.efforts ?? inherited);
    // DeepSeek's default is Max (the CEO's rule), unless the listing itself names another.
    const defaultEffort =
      raw.defaultEffort ??
      (commandCodeDeepSeek && efforts?.includes("max") ? "max" : undefined);
    // One spelling wherever it came from; see `displayLabel` (`SCRUM` 15/11, #104).
    const label = displayLabel(raw.id, raw.label ?? known?.name);
    const budget = contextBudget(brand ?? groupProvider, raw.id, known);
    return {
      id: raw.id,
      label,
      /*
       * The client listing dates nothing: its own curated list is the current line, and a model with
       * no date must not fall to "Older models" because models.dev happens to date a neighbour.
       */
      tier:
        newest > 0 && !(raw.authoritative && created === 0)
          ? recent
            ? "current"
            : "older"
          : "current",
      // CommandCode says what is new itself (`display.badge`); a date models.dev gives a neighbour is not that.
      isNew: raw.authoritative ? raw.newBadge === true : recent,
      ...(raw.group ? { group: raw.group } : {}),
      ...(raw.order !== undefined ? { order: raw.order } : {}),
      ...(created > 0
        ? { releaseDate: new Date(created * 1000).toISOString() }
        : {}),
      ...(brand ? { vendor: brand } : {}),
      ...(raw.images !== undefined
        ? { images: raw.images }
        : known?.images !== undefined
          ? { images: known.images }
          : {}),
      ...(efforts && efforts.length > 0 ? { efforts } : {}),
      ...(defaultEffort && efforts?.includes(defaultEffort)
        ? { defaultEffort }
        : {}),
      contextWindow: budget.contextWindow,
      maxOutputTokens: budget.maxOutputTokens,
      provider: groupProvider,
      account: {
        id: account.id,
        label: account.label,
        via: account.kind === "subscription" ? "subscription" : "key",
      },
    };
  }

  async function refreshAccount(
    scope: Scope,
    account: AccountRow,
  ): Promise<void> {
    const key = `${scopeKey(scope)}:${account.id}`;
    const running = inFlight.get(key);
    if (running) return running;
    const generation = forgotten.get(key) ?? 0;
    const task = (async () => {
      try {
        const proxy = await deps.proxyFor(scope);
        const base = proxy.baseUrlFor(account.provider).replace(/\/+$/, "");
        /*
         * The Codex backend of a ChatGPT plan gates its listing on the client version it is asked
         * as, and answers 404 to a bare `/models`; every other provider ignores the parameter. Left
         * out, a connected plan listed nothing and the picker stayed on the installation's one model.
         */
        const version =
          account.provider === "openai-codex"
            ? `&client_version=${encodeURIComponent(CODEX_CLIENT_VERSION)}`
            : "";
        /*
         * CommandCode ALSO SERVES A CLIENT LISTING (`?view=client`, #393) that says, model by model,
         * the name to show and the thinking levels it takes: what its own CLI reads. The plain
         * listing carries neither, which is how DeepSeek came to show "Max" alone.
         */
        const clientView = COMMANDCODE_PROVIDERS.has(account.provider)
          ? "&view=client"
          : "";
        const url = `${base}/models?account=${encodeURIComponent(account.poolEntryId)}${version}${clientView}`;
        const response = await request(url, {
          headers: { authorization: `Bearer ${proxy.token}` },
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          await response.body?.cancel();
          if ((forgotten.get(key) ?? 0) !== generation) return;
          log(
            JSON.stringify({
              type: "account-model-list-unreadable",
              provider: account.provider,
              status: response.status,
            }),
          );
          /*
           * A SIGN-IN THE PROVIDER NO LONGER TAKES (#365). Hermes keeps the entry "ok" until a run
           * fails on it, so a ChatGPT plan whose login expired still read "Working" on My AI
           * accounts while every listing answered 401. The row is marked to reconnect, which the
           * screen already says as "Needs reconnecting"; a later listing that works clears it.
           */
          if (response.status === 401 && account.status !== "reconnect")
            await deps.store
              .update(scope, account.id, {
                status: "reconnect",
                lastError: "sign_in_expired",
              })
              .catch(() => undefined);
          return;
        }
        if ((forgotten.get(key) ?? 0) !== generation) return;
        if (account.status === "reconnect")
          await deps.store
            .update(scope, account.id, { status: "ok", lastError: null })
            .catch(() => undefined);
        const body: unknown = await response.json();
        const client = clientView ? parseClientListing(body, now()) : undefined;
        const entries = client?.entries ?? parseListing(body, now());
        const newest = entries.reduce(
          (latest, entry) =>
            Math.max(
              latest,
              entry.created,
              deps.capabilitiesFor(
                modelVendor(entry.id) ?? vendorOf(account.provider),
                entry.id.split("/").at(-1) ?? entry.id,
              )?.released ?? 0,
            ),
          0,
        );
        const order = new Map(
          entries.map((entry) => [entry.id, entry.order] as const),
        );
        const models = entries
          .map((entry) => enrich(account, entry, newest))
          .filter((entry): entry is AccountModelOption => entry !== null)
          .sort((left, right) => {
            // The provider's own order, when its listing gives one (#393); else newest first.
            const leftAt = order.get(left.id);
            const rightAt = order.get(right.id);
            if (
              leftAt !== undefined &&
              rightAt !== undefined &&
              leftAt !== rightAt
            )
              return leftAt - rightAt;
            const leftDate = Date.parse(left.releaseDate ?? "") || 0;
            const rightDate = Date.parse(right.releaseDate ?? "") || 0;
            return rightDate - leftDate || left.id.localeCompare(right.id);
          });
        if ((forgotten.get(key) ?? 0) !== generation) return;
        cache.set(key, {
          models,
          at: now(),
          ...(client?.refreshAfterMs ? { ttl: client.refreshAfterMs } : {}),
        });
      } catch (error) {
        log(
          JSON.stringify({
            type: "account-model-list-unreadable",
            provider: account.provider,
            reason: error instanceof Error ? error.name : "unknown",
          }),
        );
      }
    })();
    inFlight.set(key, task);
    // Only this start may remove its own entry: a reconnect can have started a newer one.
    void task.finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
    return task;
  }

  async function listingFor(
    scope: Scope,
    account: AccountRow,
  ): Promise<AccountModelOption[]> {
    const key = `${scopeKey(scope)}:${account.id}`;
    const cached = cache.get(key);
    if (!cached) {
      /*
       * THE FIRST READ IS BOUNDED (#559). The refresh keeps running after the clock, so a slow
       * account is filled in for the next caller; this one answers without it instead of waiting
       * the provider's whole 15 s timeout. All accounts start together, so the wall clock is the
       * slowest fast account, never the sum.
       */
      await atMost(refreshAccount(scope, account), listingWaitMs);
      return cache.get(key)?.models ?? [];
    }
    if (now() - cached.at >= (cached.ttl ?? freshMs)) {
      void refreshAccount(scope, account);
    }
    return cached.models;
  }

  /**
   * The pool's own model cooldowns, per account, for the models a person must not be offered.
   *
   * Read on every listing rather than cached with the models: a cooldown starts when a run is
   * refused and lifts when the plan's window resets, and a picker left open across either must not
   * keep the old answer. One pool read per provider, already cheap and memoized by the pool.
   */
  async function modelCooldownsFor(
    scope: Scope,
    accounts: AccountRow[],
  ): Promise<Map<string, PoolEntryState>> {
    const byEntry = new Map<string, PoolEntryState>();
    const pool = deps.pool;
    if (!pool) return byEntry;
    const providers = new Set(accounts.map((account) => account.provider));
    await Promise.all(
      [...providers].map(async (provider) => {
        try {
          const listing = (await pool.invoke(scope, provider, "list", {})) as {
            accounts?: Array<PoolEntryState & { id: string }>;
          };
          for (const entry of listing.accounts ?? [])
            byEntry.set(entry.id, entry);
        } catch {
          // A pool that cannot be asked leaves the models unmarked, which is the old behaviour.
        }
      }),
    );
    return byEntry;
  }

  async function modelsFor(input: {
    actorId?: string | null;
    companyOnly?: boolean;
    runnableOnly?: boolean;
  }): Promise<AccountModelOption[]> {
    const scopes: Scope[] = [];
    if (!input.companyOnly && input.actorId) {
      scopes.push({ kind: "person", userId: input.actorId });
    }
    if (!deps.companyAllowed || (await deps.companyAllowed()))
      scopes.push({ kind: "company" });
    const seen = new Set<string>();
    const models: AccountModelOption[] = [];
    for (const scope of scopes) {
      const accounts = (await listAccounts(scope))
        .filter((account) => LISTABLE.has(account.provider))
        .filter(
          (account) =>
            !input.runnableOnly || runnablePoolProvider(account.provider),
        );
      /*
       * A row whose vault entry is gone is not a model to offer: choosing it used to reach the
       * proxy and fail at run time. Only the runnable view filters, because the admin's allowlist
       * view still needs to say which models the company's accounts once served.
       */
      const runnable = input.runnableOnly
        ? await runnableAccounts(scope, accounts)
        : accounts;
      const cooldowns = await modelCooldownsFor(scope, runnable);
      const listings = await Promise.all(
        runnable.map(async (account) => ({
          account,
          models: await listingFor(scope, account),
        })),
      );
      for (const { account, models: listed } of listings) {
        /*
         * A MODEL THE ACCOUNT WAS REFUSED FOR, marked rather than hidden (#379 R04). The listing is
         * the provider's public catalogue and says nothing about the plan, so a model outside it
         * was offered exactly like the ones that work. Hiding it is the other option and the wrong
         * one: the listing is cached, the refusal arrives later, and a row that silently vanishes
         * from a picker somebody already chose from reads as a bug. The bench is model-scoped
         * (#371 R01), so the rest of the same account is still offered.
         */
        const entry = account.poolEntryId
          ? cooldowns.get(account.poolEntryId)
          : undefined;
        /*
         * #621: the account's own state travels with its models. The picker still lists them, so
         * the person can see why a connected account is not being used; `reachable` refuses to
         * choose one, and the billing fallback filters before proposing it.
         */
        // No entry means the pool was not asked (or this runtime has no pool): not a reconnect.
        const accountState = entry
          ? accountStatus(entry, now()).status
          : undefined;
        for (const model of listed) {
          const key = JSON.stringify([
            model.provider,
            model.id,
            model.account.id,
          ]);
          if (seen.has(key)) continue;
          seen.add(key);
          models.push({
            ...model,
            ...(accountState && accountState !== "ok"
              ? { accountStatus: accountState }
              : {}),
            ...(modelRefusedForAccount(entry, model.id, now())
              ? { notInPlan: true }
              : {}),
          });
        }
      }
    }
    return models;
  }

  /**
   * EVERY ACCOUNT THE PERSON MAY PICK FROM (#544), models or no models.
   *
   * The picker's column used to be derived from the models it was given, so an account whose
   * listing came back empty — a provider that refused `/models` for a moment, a plan whose login
   * was mid-refresh — vanished from the selector entirely. The person then had no way to choose
   * that plan or to see that it was connected. This answers the accounts as themselves: the label,
   * the vendor, whether the listing could be read, and whether it needs reconnecting.
   */
  async function accountsFor(input: {
    actorId?: string | null;
    companyOnly?: boolean;
    runnableOnly?: boolean;
  }): Promise<
    Array<{
      id: string;
      label: string;
      via: "subscription" | "key";
      provider: string;
      modelsListed: boolean;
      needsReconnect?: boolean;
    }>
  > {
    const scopes: Scope[] = [];
    if (!input.companyOnly && input.actorId) {
      scopes.push({ kind: "person", userId: input.actorId });
    }
    if (!deps.companyAllowed || (await deps.companyAllowed()))
      scopes.push({ kind: "company" });
    const seen = new Set<string>();
    const out: Array<{
      id: string;
      label: string;
      via: "subscription" | "key";
      provider: string;
      modelsListed: boolean;
      needsReconnect?: boolean;
    }> = [];
    for (const scope of scopes) {
      const rows = (await listAccounts(scope))
        .filter((account) => LISTABLE.has(account.provider))
        .filter(
          (account) =>
            !input.runnableOnly || runnablePoolProvider(account.provider),
        );
      const runnable = input.runnableOnly
        ? await runnableAccounts(scope, rows)
        : rows;
      /*
       * A row the pool no longer knows is not hidden: it is the account the person must reconnect,
       * and the screen already has that word for it. It simply contributes no models.
       */
      const byId = new Map(runnable.map((account) => [account.id, account]));
      for (const account of rows) {
        if (seen.has(account.id)) continue;
        seen.add(account.id);
        const cached = cache.get(`${scopeKey(scope)}:${account.id}`);
        out.push({
          id: account.id,
          label: account.label,
          via: account.kind === "subscription" ? "subscription" : "key",
          provider: account.provider,
          modelsListed: (cached?.models.length ?? 0) > 0,
          ...(byId.has(account.id) ? {} : { needsReconnect: true }),
        });
      }
    }
    return out;
  }

  /**
   * The account a picked model came from, as the run needs it: the pool provider and the account id.
   * Bound to the actor, like `modelsFor`: a personal account is only found for its owner, and the
   * company's account is the fallback after the person's own. Null when the account no longer exists
   * for this actor or its provider is not runnable through the proxy.
   */
  async function routeFor(input: {
    actorId?: string | null;
    accountId: string;
    companyOnly?: boolean;
  }): Promise<{
    accountId: string;
    poolProvider: string;
    via: "subscription" | "key";
  } | null> {
    const scopes: Scope[] = [];
    if (!input.companyOnly && input.actorId) {
      scopes.push({ kind: "person", userId: input.actorId });
    }
    if (!deps.companyAllowed || (await deps.companyAllowed())) {
      scopes.push({ kind: "company" });
    }
    for (const scope of scopes) {
      const account = (await listAccounts(scope)).find(
        (row) => row.id === input.accountId,
      );
      if (!account) continue;
      if (!LISTABLE.has(account.provider)) return null;
      if (!runnablePoolProvider(account.provider)) return null;
      /*
       * The same rule the runnable catalogue applies. This is the last check before a run: a pick
       * saved before the entry disappeared, or the account behind the deployment default, must
       * fall back to the next model instead of reaching the proxy and failing.
       */
      if ((await runnableAccounts(scope, [account])).length === 0) return null;
      return {
        accountId: account.id,
        poolProvider: account.provider,
        via: account.kind === "subscription" ? "subscription" : "key",
      };
    }
    return null;
  }

  async function refreshScope(scope: Scope): Promise<void> {
    if (
      scope.kind === "company" &&
      deps.companyAllowed &&
      !(await deps.companyAllowed())
    )
      return;
    const accounts = await listAccounts(scope);
    await Promise.all(
      accounts
        .filter((account) => LISTABLE.has(account.provider))
        .map((account) => refreshAccount(scope, account)),
    );
  }

  async function refreshCached(): Promise<void> {
    const scopes = new Map<string, Scope>();
    for (const key of cache.keys()) {
      const scope = key.startsWith("company:")
        ? ({ kind: "company" } as const)
        : ({
            kind: "person",
            userId: key.slice("person:".length).split(":")[0] ?? "",
          } as const);
      scopes.set(scopeKey(scope), scope);
    }
    for (const scope of await deps.store.scopes()) {
      scopes.set(scopeKey(scope), scope);
    }
    await Promise.all([...scopes.values()].map((scope) => refreshScope(scope)));
  }

  /**
   * Whether any runnable account already has a model to offer (#559).
   *
   * The onboarding only needs one usable account, not the whole list. Each account is asked at
   * once and the answer is true as soon as one of them names a model; a slow account is capped by
   * `listingWaitMs` like every first listing, so the check cannot wait the providers out.
   */
  async function hasModel(input: {
    actorId?: string | null;
    companyOnly?: boolean;
  }): Promise<boolean> {
    const scopes: Scope[] = [];
    if (!input.companyOnly && input.actorId)
      scopes.push({ kind: "person", userId: input.actorId });
    if (!deps.companyAllowed || (await deps.companyAllowed()))
      scopes.push({ kind: "company" });
    for (const scope of scopes) {
      const accounts = (await listAccounts(scope))
        .filter((account) => LISTABLE.has(account.provider))
        .filter((account) => runnablePoolProvider(account.provider));
      const runnable = await runnableAccounts(scope, accounts);
      if (runnable.length === 0) continue;
      const found = await new Promise<boolean>((resolve) => {
        let pending = runnable.length;
        const done = (value: boolean) => {
          if (value) resolve(true);
          else if (--pending === 0) resolve(false);
        };
        for (const account of runnable)
          listingFor(scope, account).then(
            (models) => done(models.length > 0),
            () => done(false),
          );
      });
      if (found) return true;
    }
    return false;
  }

  /** Drop what the scope's accounts hold; an account was added, removed or reconnected (#559). */
  function forgetScope(scope: Scope): void {
    const prefix = `${scopeKey(scope)}:`;
    const keys = new Set([...cache.keys(), ...inFlight.keys()]);
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue;
      cache.delete(key);
      inFlight.delete(key);
      forgotten.set(key, (forgotten.get(key) ?? 0) + 1);
    }
  }

  /** Drop one account's listing and metadata; its credential or pool entry changed (#559). */
  function forgetAccount(scope: Scope, accountId: string): void {
    const key = `${scopeKey(scope)}:${accountId}`;
    cache.delete(key);
    inFlight.delete(key);
    forgotten.set(key, (forgotten.get(key) ?? 0) + 1);
  }

  return {
    modelsFor,
    accountsFor,
    routeFor,
    hasModel,
    forgetScope,
    forgetAccount,
    refreshScope,
    refreshCached,
    start(): () => void {
      const refresh = () => void refreshCached().catch(() => undefined);
      refresh();
      timer ??= setInterval(refresh, refreshMs);
      timer.unref?.();
      unsubscribe ??= onModelRejected(refresh);
      return () => {
        if (timer) clearInterval(timer);
        timer = undefined;
        unsubscribe?.();
        unsubscribe = undefined;
      };
    },
  };
}

export type AccountModelCatalogue = ReturnType<
  typeof createAccountModelCatalogue
>;
