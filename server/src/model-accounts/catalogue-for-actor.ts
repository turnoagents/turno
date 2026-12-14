import {
  type ModelFallbackLocale,
  modelFallbackNotice,
  noRunnableModelNotice,
} from "@openbot/shared/model-fallback";
import type { FallbackCandidate } from "../agents/fallback-chain";
import {
  type AvailableModels,
  type CatalogueAccount,
  EFFORT_ORDER,
  type ModelCatalogue,
  type ModelCatalogueReader,
  type ModelOption,
  modelLabel,
  modelVendor,
  type RunChoice,
} from "../model-catalogue";
import { accountOutOfCredit } from "./account-cooldown";
import type { AccountModelCatalogue } from "./catalogue";
import { sameModelFamily } from "./model-identity";

/** A run that cannot start because no account (and no deployment key) serves a model (#188). */
export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelUnavailableError";
  }
}

/** The actor's catalogue, plus the account failover a billing refusal needs (#558). */
export type ActorModelCatalogueReader = ModelCatalogueReader & {
  billingFallbacks(choice: RunChoice): Promise<FallbackCandidate[]>;
  /** Whether a run can start now, as soon as one of the sources says yes (#559). */
  usable(): Promise<boolean>;
};

/**
 * Each account remains separately selectable. The first account matching an installation model keeps the base entry's
 * order and label, and adds who serves it, the account, the subscription/key kind and any efforts the
 * account's listing knows — the same model, now visibly reachable from that account.
 */
function mergeModels(
  base: readonly ModelOption[],
  extra: readonly ModelOption[],
): ModelOption[] {
  const merged = [...base];
  const claimedBase = new Set<string>();
  for (const model of extra) {
    const index = !claimedBase.has(model.id)
      ? merged.findIndex((entry) => entry.id === model.id && !entry.account)
      : -1;
    if (index < 0) {
      merged.push(model);
      continue;
    }
    const existing = merged[index];
    if (!existing) continue;
    claimedBase.add(model.id);
    merged[index] = {
      ...existing,
      ...model,
      label: existing.label || model.label,
      tier: existing.tier ?? model.tier,
      isNew: existing.isNew || model.isNew,
      releaseDate: existing.releaseDate ?? model.releaseDate,
      vendor: existing.vendor ?? model.vendor,
      efforts: model.efforts ?? existing.efforts,
      defaultEffort: model.defaultEffort ?? existing.defaultEffort,
    };
  }
  return merged;
}

/**
 * The flagship each connected vendor's own account should lead with when nobody saved a model.
 *
 * NOT IN `shared/model-providers.json`: that file describes the INSTALLATION's providers, and its
 * `default_model` is validated against `PROVIDER_IDS` (OpenAI, Anthropic, Google). CommandCode is an
 * account vendor reached through the pool, not an installation provider; putting it there would
 * make it a provider every Bot must have a key for. The ids below are the ones its own listing
 * returns. CommandCode also resells GPT-6 Astra, so leaving the installation default in place made
 * a person with only CommandCode open on "GPT-6 Astra · CommandCode-1" (#316); the DeepSeek line is
 * the one the team uses and the one the account should lead with.
 */
const PREFERRED_ACCOUNT_DEFAULT: Readonly<Record<string, string>> = {
  commandcode: "deepseek/deepseek-v4.1-flash",
  "commandcode-anthropic": "deepseek/deepseek-v4.1-flash",
  /*
   * OpenCode Go lists its own line with DeepSeek V4.1 Flash first and marks it featured; the
   * account also lists free demonstration models (`beam-free`, `hungerg-free`) later. The team
   * uses the DeepSeek line on this account, so the account leads with it instead of whichever row
   * happened to sort first (#553).
   */
  "opencode-go": "deepseek-v4.1-flash",
  openai: "gpt-6-astra",
  anthropic: "claude-opus-5-5",
};

/**
 * A free or demonstration model, as the listing names it. These may be useful to try, but they
 * are never the default while the same account serves a paid model (#553): `beam-free` won the
 * OpenCode Go default because it sorted before DeepSeek by id, not because it is the account's
 * line.
 */
function isFreeOrDemo(model: ModelOption): boolean {
  return /(^|[-_/ ])free($|[-_/ ])|\bdemo\b/i.test(
    `${model.id} ${model.label ?? ""}`,
  );
}

/** The deployment default the admin saved, when it is served by a company account. */
export type DeploymentDefault = {
  provider: string;
  model: string;
  accountBacked: boolean;
};

/** Whether an account model is the one the deployment default names. */
function matchesAccountDefault(provider: string, model: ModelOption): boolean {
  if (!model.account) return false;
  if (provider === "openai-chatgpt")
    return model.provider === "openai" && model.account.via === "subscription";
  return model.provider === provider;
}

function effortRank(effort: string | undefined): number {
  if (!effort) return -1;
  const at = (EFFORT_ORDER as readonly string[]).indexOf(effort);
  return at === -1 ? EFFORT_ORDER.length : at;
}

/**
 * THE "NEW" TAG ONLY WHERE IT TELLS TWO MODELS APART (`SCRUM` 15/11, #104).
 *
 * `isNew` is computed per listing, as "made within 120 days of the newest one in THIS list". Read on
 * its own that is a fact about the list, not about the model: a provider whose whole catalogue was
 * released inside the window marks every row, and a person looking at nine tags learns nothing. The
 * CEO's report was exactly that — nine models, nine "Novo".
 *
 * So the tag is kept only where the list can support it: at least one row new AND at least one row
 * not, which is the case where the word distinguishes something. When every row would be tagged,
 * none is; the same when none would be. Nothing else about the model changes, and this runs after
 * the merge so it sees the list the person actually reads.
 */
export function badgeNew(models: ModelOption[]): ModelOption[] {
  const tagged = models.filter((model) => model.isNew).length;
  // Some new and some not: the word earns its place.
  if (tagged > 0 && tagged < models.length) return models;
  // Nothing to distinguish: no row carries the tag.
  if (tagged === 0) return models;
  return models.map((model) => ({ ...model, isNew: false }));
}

/**
 * One person's catalogue: the installation's listing plus the models of the accounts they may use.
 *
 * `read` is what the conversation picker shows: every proxy-served provider an account backs, because
 * the built-in Bot now builds its model from that account's protocol (`provider-routes.ts`). The
 * admin allowlist filters account models by the same `provider/model` key it uses for the
 * installation's models. `available` is the admin allowlist's view of the company's accounts.
 *
 * A personal account never appears in another person's catalogue because the account query is bound
 * to the actor id, never to a request parameter. `choose` also resolves the account's pool route at
 * pick time, so a saved pick that lost its account falls back to the default instead of running on
 * somebody else's credential.
 */
/** The provider of a Claude plan's models: a whole Bot runs on it, never one conversation (#365). */
export const AGENT_ONLY_PROVIDER = "claude-code";
/** The provider of an Antigravity plan's models: also a whole Bot, never one conversation. */
export const ANTIGRAVITY_PLAN_PROVIDER = "antigravity-plan";
export const AGENT_ONLY_PROVIDERS: ReadonlySet<string> = new Set([
  AGENT_ONLY_PROVIDER,
  ANTIGRAVITY_PLAN_PROVIDER,
]);
export function isAgentOnlyProvider(provider: string | undefined): boolean {
  return provider !== undefined && AGENT_ONLY_PROVIDERS.has(provider);
}

export function createActorModelCatalogue(options: {
  base: ModelCatalogueReader;
  accounts: AccountModelCatalogue;
  actorId: string;
  /**
   * The default the admin saved. Absent: the installation's own default. An account default
   * (`accountBacked`) makes the catalogue show that model as the default and routes a run that
   * picked nothing through the company account that serves it.
   */
  deploymentDefault?: () => Promise<DeploymentDefault | null>;
  /**
   * Whether a run on the installation's own model can start: a deployment key/plan, resolved the
   * same way the run resolves it. Absent means "assume it can", which keeps tests and deployments
   * without connected accounts on the old path.
   */
  installationCanRun?: () => Promise<boolean>;
  /**
   * Models only a whole Bot can run on, listed so the picker can offer them (#365): today the
   * person's Claude plans (`claude-code`), which run through the official CLI per Bot and never
   * through a conversation's proxy route. They join `models` only: never the default, never `extra`
   * (so `usable`, `accountBacked` and the account fallback stay as they were), and a conversation
   * pick of one is refused by `model-choice.ts`; the screen saves it on the Bot instead.
   */
  agentOnlyModels?: () => Promise<ModelOption[]>;
  /**
   * The language of the sentences a run adds when it substitutes a model or refuses to start.
   * Absent, the product's own language, pt-BR (#121); a deployment whose mark asks for English
   * passes `en`.
   */
  locale?: ModelFallbackLocale;
  /**
   * How long a reading is served without asking the accounts again (#394).
   *
   * THE CLICK THAT TOOK SECONDS. `read()` calls `modelsFor`, which asks the pool once per provider
   * and spawns a Hermes process each time — 250 ms per provider measured here. A model change
   * validated against that took longer than the click that caused it, and the picker sat disabled.
   *
   * What a save validates is not the listing's freshness: it is whether the picked model is one this
   * person may use. A listing seconds old answers that, and the run asks again at pick time
   * (`choose`), so a model an account stopped serving is still refused where it matters. Absent, the
   * old behaviour: every read asks.
   */
  cacheMs?: number;
}): ActorModelCatalogueReader {
  /*
   * STALE-WHILE-REVALIDATE, PER PERSON (#394). The first read fills it; every read inside
   * `cacheMs` answers from it and refreshes in the background, so the next read is fresh and nobody
   * waits for the pool. One map for the object, which is one person's catalogue (the factory is
   * created per actor), so a shared cache would be another person's accounts.
   */
  let cached: { at: number; value: ModelCatalogue } | undefined;
  let refreshing: Promise<ModelCatalogue> | undefined;
  const cacheMs = options.cacheMs ?? 0;
  const locale = options.locale ?? "pt-BR";

  /**
   * THE DEFAULT A NEW BOT ACTUALLY ANSWERS ON (#544).
   *
   * A model the account's plan already refused (`notInPlan`) cannot be the default: the first
   * message would be refused before the person had typed anything. The same goes for a model whose
   * account is gone. So the candidates are the reachable ones — a listed account model, or the
   * installation's own when it can run — and the saved default is honoured only inside them.
   */
  function reachable(model: ModelOption): boolean {
    if (model.notInPlan === true) return false;
    /*
     * #621: an account with no credit, cooling down, refused or gone is listed but never chosen.
     * The pool's status arrives with the listing; the credit cooldown covers the minute between a
     * 402 and the pool write, which is exactly the handoff retry window.
     */
    if (model.accountStatus && model.accountStatus !== "ok") return false;
    if (model.account && accountOutOfCredit(model.account.id)) return false;
    return true;
  }

  /** The reachable account models, paid ones first; if the account only has free ones, those. */
  function paidFirst(models: readonly ModelOption[]): ModelOption[] {
    const usable = models.filter(reachable);
    const paid = usable.filter((model) => !isFreeOrDemo(model));
    return paid.length > 0 ? paid : usable;
  }

  /**
   * The effort a model THINKS AT whatever was saved or asked (#558b).
   *
   * DEEPSEEK DEFAULTS TO `max` when nobody chose an effort, and on an account switch. The fallback
   * inherited `high` from the account that refused because both listings offered it, so the run
   * that moved to OpenCode Go kept the lower level. A person's explicit effort still wins (see the run
   * resolution); `max` fills the gap and every switched-to candidate. A listing that does not offer `max`
   * keeps whatever it and the person chose; nothing is invented.
   */
  function forcedEffort(model: ModelOption | undefined): string | undefined {
    if (!model) return undefined;
    const deepSeek = /deepseek/i.test(`${model.id} ${model.label ?? ""}`);
    return deepSeek && model.efforts?.includes("max") ? "max" : undefined;
  }

  async function defaultView(
    models: readonly ModelOption[],
    base: Pick<ModelCatalogue, "default" | "source">,
  ): Promise<{
    model: string;
    provider: string;
    configured: DeploymentDefault | null;
  }> {
    const configured = await options.deploymentDefault?.().catch(() => null);
    if (configured) {
      const found = models.find(
        (model) =>
          model.id === configured.model &&
          reachable(model) &&
          (!configured.accountBacked ||
            matchesAccountDefault(configured.provider, model)),
      );
      if (found)
        return {
          model: found.id,
          provider: found.provider ?? modelVendor(found.id) ?? base.source,
          configured,
        };
    }
    return {
      model: base.default,
      provider: modelVendor(base.default) ?? base.source,
      configured: configured ?? null,
    };
  }

  /** The same answer the run gets: a deployment key/plan, or nothing. */
  async function installationCanRun(): Promise<boolean> {
    if (!options.installationCanRun) return true;
    return options.installationCanRun().catch(() => false);
  }

  /** The company's runnable listing, for telling its accounts from the person's. */
  async function companyModels(): Promise<ModelOption[]> {
    return options.accounts
      .modelsFor({ companyOnly: true })
      .catch(() => [] as ModelOption[]);
  }

  /**
   * The first account's flagship, from the models it actually lists.
   *
   * `extra` is ordered person first, then company, and each account's models are contiguous, so the
   * first account is the one the person connected first. A preferred id that account does not list is
   * skipped rather than invented; then the installation default when this account carries it, and
   * otherwise that account's first listed model. This is what makes a CommandCode-only account lead
   * with DeepSeek 4.1 instead of the GPT-6 Astra the same account also resells.
   */
  /**
   * The model one account should lead with (#316, and #458 for the lookup).
   *
   * THE FLAG IS LOOKED UP BY THE ACCOUNT'S POOL PROVIDER, NOT BY THE MODEL'S VENDOR. A model's
   * `provider` in the catalogue is who MAKES it — `openai` for GPT-6 Astra, `deepseek` for the
   * DeepSeek line — while `PREFERRED_ACCOUNT_DEFAULT` is keyed by the account that serves them
   * (`commandcode`). Reading `first.provider` made the lookup miss every time, so a CommandCode-only
   * person opened on the installation's GPT-6 Astra instead of the DeepSeek line the team uses.
   *
   * The pool provider is not on the `ModelOption`, so the account is asked: `routeFor` already
   * answers it, and it is the same call the run makes.
   */
  async function accountDefault(
    extra: readonly ModelOption[],
    baseDefault: string,
  ): Promise<ModelOption | undefined> {
    const first = extra.find((model) => model.account !== undefined);
    if (!first?.account) return undefined;
    const accountModels = paidFirst(
      extra.filter((model) => model.account?.id === first.account?.id),
    );
    const route = await options.accounts
      .routeFor({ actorId: options.actorId, accountId: first.account.id })
      .catch(() => null);
    const preferred = route?.poolProvider
      ? PREFERRED_ACCOUNT_DEFAULT[route.poolProvider]
      : undefined;
    return (
      accountModels.find(
        (model) => model.id === preferred && reachable(model),
      ) ??
      accountModels.find(
        (model) => model.id === baseDefault && reachable(model),
      ) ??
      accountModels.find(reachable)
    );
  }

  /**
   * The runnable account model a new Bot falls back to: the person's own plan first, then the
   * company's account. `modelsFor` lists the person first, so the first non-company model wins;
   * only when there is none does the first company model. The installation's own model is the
   * caller's fallback when this returns undefined.
   */
  async function accountFallback(
    models: readonly ModelOption[],
  ): Promise<ModelOption | undefined> {
    const company = await companyModels();
    const companyAccounts = new Set(
      company
        .map((model) => model.account?.id)
        .filter((id): id is string => typeof id === "string"),
    );
    const personal = paidFirst(
      models.filter(
        (model) =>
          model.account !== undefined && !companyAccounts.has(model.account.id),
      ),
    )[0];
    if (personal) return personal;
    return paidFirst(
      models.filter(
        (model) =>
          model.account !== undefined && companyAccounts.has(model.account.id),
      ),
    )[0];
  }

  /**
   * The route for a fallback model, keeping a company account in the company scope.
   *
   * The account id alone used to be enough, and it is not: a cached default can name a model the
   * account no longer lists, and the run then reaches the proxy with a credential that cannot
   * serve it (#290). The model is checked against the listing, and another account that does
   * list it is preferred when the named one no longer does.
   */
  async function routeForFallback(accountId: string, modelId: string) {
    const company = await companyModels();
    const personal = await options.accounts
      .modelsFor({ actorId: options.actorId })
      .catch(() => [] as ModelOption[]);
    const candidates = new Map<string, ModelOption>();
    for (const model of [...personal, ...company])
      if (model.id === modelId && model.account)
        candidates.set(model.account.id, model);
    const chosen =
      candidates.get(accountId) ?? candidates.values().next().value;
    if (!chosen?.account) return null;
    const onCompany = company.some(
      (model) =>
        model.id === modelId && model.account?.id === chosen.account?.id,
    );
    return options.accounts.routeFor(
      onCompany
        ? { companyOnly: true, accountId: chosen.account.id }
        : { actorId: options.actorId, accountId: chosen.account.id },
    );
  }

  /**
   * The account column the selector draws (#544): every account the person may pick from, whether
   * or not its listing came back this time.
   */
  async function accountColumn(): Promise<CatalogueAccount[]> {
    /*
     * A CATALOGUE THAT CANNOT NAME ITS ACCOUNTS STILL DRAWS THEM (#544). The method is newer than
     * every mock and any older wiring; without it the column is built from the models, which is
     * exactly what this change exists to stop. The fallback keeps those callers working.
     */
    if (typeof options.accounts.accountsFor !== "function") {
      const seenAccounts = new Set<string>();
      const columns: CatalogueAccount[] = [];
      for (const model of await options.accounts.modelsFor({
        actorId: options.actorId,
        runnableOnly: true,
      })) {
        if (!model.account || seenAccounts.has(model.account.id)) continue;
        seenAccounts.add(model.account.id);
        columns.push({
          id: model.account.id,
          label: model.account.label,
          via: model.account.via ?? "subscription",
          provider: model.provider ?? "openai",
          modelsListed: true,
        });
      }
      return columns;
    }
    const rows = await options.accounts
      .accountsFor({ actorId: options.actorId, runnableOnly: true })
      .catch(() => []);
    return rows.map((row) => ({
      id: row.id,
      label: row.label,
      via: row.via,
      provider: row.provider,
      modelsListed: row.modelsListed,
      ...(row.needsReconnect ? { needsReconnect: true } : {}),
    }));
  }

  async function readCached(): Promise<ModelCatalogue> {
    const at = Date.now();
    const cachedValue = cached;
    if (cachedValue) {
      /*
       * AN ANSWER IN HAND IS NEVER WAITED FOR (#394, option a). Inside `cacheMs` it is served as
       * it is; past it, it is still served and a renewal starts behind the person's back, one at a
       * time. So the click that saves a model pays the pool only when this process has never read
       * this person's catalogue at all — which is the picker opening, not the save.
       *
       * What a stale answer costs is bounded: it can name a model an account stopped serving, and
       * the run asks again at pick time (`choose`). Nothing here is a security decision.
       */
      if (at - cachedValue.at >= cacheMs) {
        refreshing ??= build()
          .then((value) => {
            cached = { at: Date.now(), value };
            return value;
          })
          .finally(() => {
            refreshing = undefined;
          });
      }
      return cachedValue.value;
    }
    /*
     * Nothing at all: ask, unless a read is already asking. Two reads in a row from a cold process
     * would otherwise each spawn the pool's processes; the second joins the first.
     */
    refreshing ??= build().finally(() => {
      refreshing = undefined;
    });
    const value = await refreshing;
    cached = { at: Date.now(), value };
    return value;
  }

  async function build(): Promise<ModelCatalogue> {
    /*
     * THE FOUR SOURCES OF A CATALOGUE START TOGETHER (#559). They used to be awaited one after
     * the other: the installation's listing, then every account's models, then the deployment key
     * check, then the Claude plans. Each has its own timeout, so the screen paid their sum. They
     * do not depend on one another; only the decisions below do.
     */
    const basePromise = options.base.read();
    const extraPromise = options.accounts.modelsFor({
      actorId: options.actorId,
      runnableOnly: true,
    });
    const canRunPromise = installationCanRun();
    const agentOnlyPromise: Promise<ModelOption[]> =
      options.agentOnlyModels?.().catch(() => []) ?? Promise.resolve([]);
    const [base, extraModels, canRun, agentOnlyRaw] = await Promise.all([
      basePromise,
      extraPromise,
      canRunPromise,
      agentOnlyPromise,
    ]);
    let extra = extraModels;
    const allow = options.base.allowlist();
    if (allow?.enabled) {
      /*
       * AN ACCOUNT MODEL'S ID CAN ALREADY CARRY ITS ROUTE (#458, point 3). CommandCode lists the
       * DeepSeek line as `deepseek/deepseek-v4.1-flash`, and the allowlist writes a model as
       * `provider/id` — so composing them gave `deepseek/deepseek/deepseek-v4.1-flash` and the
       * model was dropped, which is why a CommandCode deployment could not reach the line the team
       * uses. Both spellings are accepted: the composed one, and the id as it is listed.
       */
      extra = extra.filter(
        (model) =>
          allow.models.includes(`${model.provider}/${model.id}`) ||
          allow.models.includes(model.id),
      );
    }
    const models = badgeNew(mergeModels(base.models, extra));
    const shown = await defaultView(models, base);
    let chosen = shown;
    /*
     * A CONNECTED ACCOUNT LEADS WITH ITS OWN FLAGSHIP. The installation default only stands when
     * nobody connected an account, or when the admin saved a deployment default. Before this, a
     * CommandCode account that resells GPT-6 Astra kept that installation default (and the account
     * route) even though the person never chose it (#316). The preferred id is picked from the
     * account's listing, never assumed to exist.
     */
    if (!shown.configured && extra.length > 0) {
      const fallback = await accountDefault(extra, base.default);
      if (fallback)
        chosen = {
          model: fallback.id,
          provider: fallback.provider ?? shown.provider,
          configured: null,
        };
    }
    /*
     * A deployment with no key and no account default must not send a new Bot to a model that
     * cannot start. The person's own plan is the runnable default; when there is none, the
     * company's account is, and only then the installation. The picker has to show the same model
     * `choose` will use.
     */
    if (!canRun) {
      const defaultModel = models.find((model) => model.id === chosen.model);
      if (!defaultModel?.account) {
        const fallback = await accountFallback(extra);
        if (fallback)
          chosen = {
            model: fallback.id,
            provider: fallback.provider ?? chosen.provider,
            configured: chosen.configured,
          };
      }
    }
    let agentOnly = agentOnlyRaw;
    if (allow?.enabled)
      agentOnly = agentOnly.filter((model) =>
        allow.models.includes(`${model.provider}/${model.id}`),
      );
    /*
     * A PLAN IS A WAY TO RUN, NOT A DECORATION (#456).
     *
     * `agentOnly` models — a Claude plan's — do not route a conversation through a proxy, they run
     * the whole Bot on the official CLI. That made them invisible to `usable`, which only counted an
     * installation key or a proxied account: a Mac with three Claude plans connected and no key told
     * the person "Nenhum modelo pode rodar ainda" while listing models that run perfectly well. The
     * CEO hit exactly that.
     *
     * It is safe to count them because the picker and the run agree on the model: `choose` below
     * answers the same id the catalogue defaults to, and the provisioner turns a `claude-code` pick
     * into `claudeCode: true` — the official CLI, the owner's own login, never the proxy.
     */
    /*
     * NO INSTALLATION MODEL THAT CANNOT RUN (CEO, 13/12: "um logo da OpenAI e o modelo GPT-6
     * Astra"). Without the installation's key, its default sat in the picker as an "OpenAI" account
     * of its own beside the person's plans, a model nobody can reach. When an account or a plan can
     * run, only theirs are listed.
     */
    const accountModels = models.filter((model) => model.account !== undefined);
    // With nothing else at all, the installation's list stays so "no model can run yet" has a name.
    const runnable =
      canRun || (accountModels.length === 0 && agentOnly.length === 0)
        ? models
        : accountModels;
    const listed =
      agentOnly.length > 0 ? [...runnable, ...agentOnly] : runnable;
    /*
     * AND WHEN NOTHING ELSE CAN RUN, THE DEFAULT IS THE PLAN'S FIRST MODEL. A catalogue that says
     * `usable` while pointing a new Bot at the installation default would only move the failure to
     * the first message: that model needs the key this deployment does not have.
     */
    /*
     * THE LAST WORD ON THE DEFAULT (#544). Whatever the rules above chose, a new Bot is pointed at
     * a reachable model: the account's own listed one, or the installation's when it can run. A
     * catalogue whose default was refused on the first message is the defect this closes.
     */
    const reachableDefault = listed.find(
      (model) => model.id === chosen.model && reachable(model),
    );
    if (!reachableDefault) {
      const next =
        listed.find(
          (model) => model.account !== undefined && reachable(model),
        ) ?? listed.find(reachable);
      if (next) {
        chosen = {
          model: next.id,
          provider: next.provider ?? chosen.provider,
          configured: chosen.configured,
        };
      }
    }
    let defaultId = chosen.model;
    let defaultProvider = chosen.provider;
    if (!canRun && extra.length === 0 && agentOnly.length > 0) {
      const first = agentOnly[0];
      if (first) {
        defaultId = first.id;
        defaultProvider = first.provider ?? defaultProvider;
      }
    }
    return {
      ...base,
      default: defaultId,
      models: listed,
      choosable: listed.length > 1,
      usable:
        canRun ||
        extra.some((model) => reachable(model)) ||
        agentOnly.length > 0,
      defaultProvider,
      accountBacked: extra.length > 0,
      accounts: await accountColumn(),
    };
  }

  async function available(): Promise<AvailableModels> {
    const base = await options.base.available();
    const extra = await options.accounts.modelsFor({ companyOnly: true });
    const models = mergeModels(base.models, extra);
    const shown = await defaultView(models, base);
    return {
      ...base,
      default: shown.model,
      models,
      listed: base.listed || extra.length > 0,
      defaultProvider: shown.provider,
      accountBacked: extra.length > 0,
    };
  }

  async function routeTo(model: ModelOption | undefined, companyOnly = false) {
    if (!model?.account) return null;
    // #621: a model whose account is unavailable must not get a route, even from a stale listing.
    if (!reachable(model)) return null;
    return options.accounts
      .routeFor(
        companyOnly
          ? { companyOnly: true, accountId: model.account.id }
          : { actorId: options.actorId, accountId: model.account.id },
      )
      .catch(() => null);
  }

  async function choose(
    saved:
      | {
          model?: string | null;
          effort?: string | null;
          accountId?: string | null;
          provider?: string | null;
        }
      | null
      | undefined,
    atLeast?: (typeof EFFORT_ORDER)[number],
    runOptions?: { requireRunnable?: boolean },
  ): Promise<RunChoice> {
    const catalogue = await readCached();
    const canRun = await installationCanRun();
    const savedModel = saved?.model?.trim() || undefined;
    const offers = (model: ModelOption) =>
      model.id === savedModel &&
      reachable(model) &&
      (!saved?.provider ||
        (model.provider ?? catalogue.provider) === saved.provider);
    /*
     * A MODEL SAVED WITHOUT AN ACCOUNT STILL NAMES ITS PROVIDER. An imported agent, and every row
     * older than the account column, says "DeepSeek on OpenCode Go" and not whose account. `null`
     * prefers the installation's own entry; when there is none, the first connected account of that
     * same provider answers. Read as "no account at all", the pick was lost and the run left on
     * another provider's account while the conversation's header named the saved one (#441).
     */
    const picked = savedModel
      ? (catalogue.models.find(
          (model) =>
            offers(model) &&
            (saved?.accountId === undefined ||
              (model.account?.id ?? null) === saved.accountId),
        ) ??
        (saved?.accountId === null && saved.provider
          ? catalogue.models.find(offers)
          : undefined))
      : undefined;
    const route = picked ? await routeTo(picked) : null;
    const pick =
      picked &&
      (picked.account
        ? route !== null
        : canRun || isAgentOnlyProvider(picked.provider))
        ? picked
        : undefined;

    /*
     * THE SAVED MODEL MAY BE ONE THE PLAN REFUSED (#188). `modelsFor` marks it rather than hiding
     * it (#379 R04), and the picker needed that mark; the run must not spend it. `reachable` is the
     * same rule the #544 default already used, applied here to the row the run is about to send.
     */
    /*
     * The plan's own mark is read by id alone: a stale provider on the saved row must not turn
     * "the plan refused it" into "it is not connected", because those are different sentences.
     */
    const refusedRow = savedModel
      ? catalogue.models.find((model) => model.id === savedModel)
      : undefined;
    const reason =
      savedModel && !pick
        ? refusedRow?.notInPlan === true
          ? ("not_in_plan" as const)
          : ("not_connected" as const)
        : undefined;

    const configured = await options.deploymentDefault?.().catch(() => null);
    const catalogueDefault = catalogue.models.find(
      (entry) => entry.id === catalogue.default && reachable(entry),
    );
    let model = pick ?? catalogueDefault;
    let modelRoute = pick ? route : await routeTo(catalogueDefault);

    /*
     * WHEN THE SAVED MODEL CANNOT RUN, THE CONNECTED ACCOUNT'S DEFAULT ANSWERS. Not another row
     * from the same refused plan and not the installation's model when the person has an account:
     * the run belongs to the account, so it leads with a model that account serves. The picker's
     * default is tried first; then the first account model whose route still resolves.
     */
    if (reason) {
      const candidates = paidFirst(
        catalogue.models.filter((entry) => entry.account !== undefined),
      );
      const ordered = [
        ...(catalogueDefault?.account ? [catalogueDefault] : []),
        ...candidates.filter((entry) => entry !== catalogueDefault),
      ];
      for (const candidate of ordered) {
        const candidateRoute = await routeTo(candidate);
        if (candidateRoute) {
          model = candidate;
          modelRoute = candidateRoute;
          break;
        }
      }
    }

    if (
      !pick &&
      model?.account &&
      model.id === configured?.model &&
      configured?.accountBacked &&
      matchesAccountDefault(configured.provider, model)
    ) {
      /*
       * The deployment default belongs to the COMPANY, never to a person who happens to have the
       * same vendor/model. `modelsFor` puts the person's account first, so ask the company listing
       * directly and route the account it names.
       */
      const companyModels = await options.accounts.modelsFor({
        companyOnly: true,
      });
      const companyDefault = companyModels.find(
        (entry) =>
          entry.id === configured.model &&
          matchesAccountDefault(configured.provider, entry),
      );
      const companyRoute = await routeTo(companyDefault, true);
      if (companyRoute) {
        model = companyDefault;
        modelRoute = companyRoute;
      }
    }
    /*
     * The default `read()` chose is the person's own model: route the account that serves it,
     * whether or not an installation key also exists. A CommandCode default picked because the
     * person's account leads is not allowed to leave without its route (#316).
     */
    if (!pick && model?.account && modelRoute === null)
      modelRoute = await routeForFallback(model.account.id, model.id);

    const id = model?.id ?? catalogue.default;
    const runnable =
      Boolean(pick) ||
      (model?.account
        ? modelRoute !== null
        : canRun || isAgentOnlyProvider(model?.provider));
    /*
     * A RUN WITH NOTHING TO ANSWER ON SAYS SO BEFORE THE PROVIDER DOES (#188). The picker keeps
     * working with the same catalogue; only a run refuses, and only when neither an account nor
     * the deployment's own key can answer.
     */
    if (runOptions?.requireRunnable && !runnable)
      throw new ModelUnavailableError(noRunnableModelNotice(locale));

    /*
     * DEEPSEEK IS ALWAYS `max` (#558b); every other model keeps the effort that was saved. A
     * substitution with no supported effort still takes the unattended `atLeast`, as before.
     */
    /*
     * A person's own pick of effort is kept, DeepSeek included: `max` is the default a DeepSeek run
     * gets when nobody chose (and on an account switch, below), not an override of a choice.
     */
    const effort =
      saved?.effort && model?.efforts?.includes(saved.effort)
        ? saved.effort
        : (forcedEffort(model) ??
          (atLeast &&
          model?.efforts?.includes(atLeast) &&
          effortRank(model.defaultEffort) < effortRank(atLeast)
            ? atLeast
            : undefined));
    const substitution =
      reason && savedModel && id !== savedModel
        ? {
            requested: savedModel,
            chosen: id,
            reason,
            notice: modelFallbackNotice(
              { requested: savedModel, chosen: id, reason },
              locale,
            ),
          }
        : undefined;
    return {
      model: id,
      label: model?.label ?? modelLabel(id),
      ...(model?.provider ? { vendor: model.provider } : {}),
      ...(modelRoute ? { route: modelRoute } : {}),
      ...(effort ? { effort } : {}),
      ...(model?.images !== undefined ? { images: model.images } : {}),
      ...(model?.contextWindow !== undefined
        ? { contextWindow: model.contextWindow }
        : {}),
      ...(model?.maxOutputTokens !== undefined
        ? { maxOutputTokens: model.maxOutputTokens }
        : {}),
      ...(substitution ? { substitution } : {}),
      listed: true,
    };
  }

  /**
   * The accounts a billing refusal can move to (#558).
   *
   * Another account that serves the same model comes first, in the catalogue's account order; when
   * none does, the paid default of the first account whose route still resolves. A route is the
   * same check the run makes, so an account the pool reports without balance is not offered.
   */
  async function billingFallbacks(
    choice: RunChoice,
  ): Promise<FallbackCandidate[]> {
    /*
     * ONLY A CHOSEN ACCOUNT MOVES TO ANOTHER ACCOUNT. A deployment key that ran out of credit is
     * the deployment's to fix; silently spending somebody's connected account would change who
     * pays without them asking.
     */
    const primary = choice.route?.accountId;
    if (!primary) return [];
    const catalogue = await readCached();
    const candidates: FallbackCandidate[] = [];
    const seen = new Set<string>();
    const add = (model: ModelOption) => {
      if (!model.account || model.account.id === primary) return;
      const key = `${model.account.id}:${model.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      /*
       * The switch carries the effort the candidate will really use: DeepSeek at `max`, anything
       * else at the effort the refused run had when this model accepts it (#558b).
       */
      const effort =
        forcedEffort(model) ??
        (choice.effort && model.efforts?.includes(choice.effort)
          ? choice.effort
          : undefined);
      candidates.push({
        provider: model.provider ?? catalogue.provider,
        model: model.id,
        accountId: model.account.id,
        ...(model.label ? { label: model.label } : {}),
        accountLabel: model.account.label,
        ...(effort ? { effort } : {}),
      });
    };

    /*
     * ONE CANDIDATE PER ACCOUNT. An account can list the same model twice (the prefix is its
     * route, not another model), and offering both would retry that account, and its spent card,
     * with a different spelling of the id.
     */
    const sameModel = new Set<string>();
    for (const model of catalogue.models) {
      if (
        !model.account ||
        model.account.id === primary ||
        sameModel.has(model.account.id) ||
        !sameModelFamily(model.id, choice.model) ||
        !reachable(model)
      )
        continue;
      if (await routeTo(model)) {
        add(model);
        sameModel.add(model.account.id);
      }
    }
    if (candidates.length > 0) return candidates;

    const accounts = new Set<string>();
    for (const model of catalogue.models) {
      if (!model.account || model.account.id === primary) continue;
      if (accounts.has(model.account.id)) continue;
      accounts.add(model.account.id);
      const route = await routeTo(model);
      if (!route) continue;
      const paid = paidFirst(
        catalogue.models.filter(
          (entry) => entry.account?.id === model.account?.id,
        ),
      );
      const preferred = route.poolProvider
        ? PREFERRED_ACCOUNT_DEFAULT[route.poolProvider]
        : undefined;
      const chosen =
        paid.find((entry) => entry.id === preferred) ??
        paid.find((entry) => entry.id === catalogue.default) ??
        paid[0];
      if (chosen) add(chosen);
    }
    return candidates;
  }

  /**
   * Whether any source can serve a run now, without waiting for all of them (#559).
   *
   * The onboarding asked `read()` for this and paid for the whole catalogue: every account's
   * listing, the installation's, the Claude plans. Here the three checks start together and the
   * answer is true on the first yes; `hasModel` itself stops at the first account that names a
   * model and caps a slow one.
   */
  async function usable(): Promise<boolean> {
    const checks: Promise<boolean>[] = [
      installationCanRun(),
      (options.agentOnlyModels?.().catch(() => []) ?? Promise.resolve([])).then(
        (models) => models.length > 0,
      ),
      options.accounts.hasModel({ actorId: options.actorId }),
    ];
    return new Promise<boolean>((resolve) => {
      let pending = checks.length;
      for (const check of checks)
        check.then(
          (value) => {
            if (value) resolve(true);
            else if (--pending === 0) resolve(false);
          },
          () => {
            if (--pending === 0) resolve(false);
          },
        );
    });
  }

  async function modelsNow(): Promise<ModelOption[]> {
    return (await readCached()).models;
  }

  return {
    source: options.base.source,
    read: readCached,
    available,
    choose,
    billingFallbacks,
    usable,
    capabilityFor: (vendor, id) => options.base.capabilityFor(vendor, id),
    allowlist: () => options.base.allowlist(),
    async allows(id: string): Promise<boolean> {
      return (await modelsNow()).some((model) => model.id === id);
    },
    async effortsFor(id: string): Promise<string[]> {
      return (
        (await modelsNow()).find((model) => model.id === id)?.efforts ?? []
      );
    },
    async refresh(): Promise<void> {
      await Promise.all([
        options.base.refresh(),
        options.accounts.refreshScope({
          kind: "person",
          userId: options.actorId,
        }),
        options.accounts.refreshScope({ kind: "company" }),
      ]);
    },
    start(): () => void {
      // The base and the account catalogue are started once by the deployment, not per actor.
      return () => {};
    },
  };
}
