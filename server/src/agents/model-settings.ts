import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type AgentFallbackChain,
  type AgentModelPick,
  type AgentReserveState,
  agentModelSettings,
} from "../db/schema";
import type { FallbackCandidate } from "./fallback-chain";

/**
 * The model an agent runs on and the models it falls back to, as the panel saves them.
 *
 * A key that is absent is "leave it as it was"; `null` clears it. The agent's pick is checked against
 * the actor's catalogue when it is saved, and {@link choose} checks it again at run time, where a model
 * that was withdrawn meanwhile falls back to the default instead of failing the run.
 */
export type AgentModelSettingsInput = {
  model?: AgentModelPick | null;
  fallback?: AgentFallbackChain | null;
};

/** One offered model, as the actor's catalogue lists it. Optional fields are read only when present. */
export type OfferedModel = {
  id: string;
  provider?: string;
  account?: { id: string } | null;
  efforts?: readonly string[];
  defaultEffort?: string;
};

/** The actor's catalogue, reduced to what a pick is checked against. */
export type OfferedCatalogue = {
  provider: string;
  models: readonly OfferedModel[];
};

export const MAX_FALLBACKS = 10;
export const MAX_RESERVES = 4;

/** Text a person typed for a provider, model, account or effort: short, no edge spaces, no control characters. */
function isText(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 200 &&
    value.trim() === value &&
    !/\p{Cc}/u.test(value)
  );
}

type ParseResult =
  | { ok: true; value: AgentModelSettingsInput }
  | { ok: false; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCandidate(
  input: unknown,
  label: string,
): { provider: string; model: string; accountId: string | null } | string {
  if (!isObject(input)) return `${label} must be an object.`;
  const { provider, model, accountId } = input;
  if (typeof provider !== "string" || !isText(provider))
    return `${label} needs a provider.`;
  if (typeof model !== "string" || !isText(model))
    return `${label} needs a model.`;
  if (
    accountId !== undefined &&
    accountId !== null &&
    (typeof accountId !== "string" || !isText(accountId))
  )
    return `${label} has an invalid account.`;
  return {
    provider,
    model,
    accountId: typeof accountId === "string" ? accountId : null,
  };
}

/** Shape only: what the body may say. Whether the catalogue offers it is {@link checkAgentModels}. */
export function parseAgentModelInput(input: unknown): ParseResult {
  if (!isObject(input))
    return { ok: false, error: "Model input must be an object." };
  const value: AgentModelSettingsInput = {};
  if ("model" in input) {
    if (input.model === null) value.model = null;
    else {
      const parsed = parseCandidate(input.model, "The model");
      if (typeof parsed === "string") return { ok: false, error: parsed };
      const effort =
        input.model && isObject(input.model) ? input.model.effort : undefined;
      if (
        effort !== undefined &&
        effort !== null &&
        (typeof effort !== "string" || !isText(effort))
      )
        return { ok: false, error: "The model's effort is invalid." };
      value.model = {
        provider: parsed.provider,
        model: parsed.model,
        accountId: parsed.accountId,
        effort: typeof effort === "string" ? effort : null,
      };
    }
  }
  if ("fallback" in input) {
    if (input.fallback === null) value.fallback = null;
    else {
      const fallback = input.fallback;
      if (!isObject(fallback))
        return { ok: false, error: "The fallback must be an object." };
      if (fallback.policy !== "ask" && fallback.policy !== "auto")
        return { ok: false, error: "The fallback policy must be ask or auto." };
      if (!Array.isArray(fallback.order))
        return { ok: false, error: "The fallback order must be a list." };
      const maxEntries =
        fallback.policy === "auto" ? MAX_RESERVES : MAX_FALLBACKS;
      if (fallback.order.length > maxEntries)
        return {
          ok: false,
          error:
            fallback.policy === "auto"
              ? `A reserve list holds at most ${MAX_RESERVES} accounts.`
              : `A fallback list holds at most ${MAX_FALLBACKS} models.`,
        };
      const rotation =
        fallback.rotation === undefined
          ? undefined
          : fallback.rotation === "none" || fallback.rotation === "pace"
            ? fallback.rotation
            : "invalid";
      if (rotation === "invalid")
        return {
          ok: false,
          error: "The rotation mode must be none or pace.",
        };
      const order: AgentFallbackChain["order"] = [];
      for (const [index, entry] of fallback.order.entries()) {
        const parsed = parseCandidate(entry, `Fallback ${index + 1}`);
        if (typeof parsed === "string") return { ok: false, error: parsed };
        const effort =
          entry && isObject(entry) ? entry.reasoningEffort : undefined;
        if (
          effort !== undefined &&
          effort !== null &&
          (typeof effort !== "string" || !isText(effort))
        )
          return {
            ok: false,
            error: `Fallback ${index + 1}'s effort is invalid.`,
          };
        order.push({
          provider: parsed.provider,
          model: parsed.model,
          accountId: parsed.accountId,
          reasoningEffort: typeof effort === "string" ? effort : null,
        });
      }
      value.fallback = {
        policy: fallback.policy,
        order,
        ...(rotation ? { rotation } : {}),
      };
    }
  }
  return { ok: true, value };
}

function sameCandidate(
  a: { provider: string; model: string; accountId?: string | null },
  b: { provider: string; model: string; accountId?: string | null },
): boolean {
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    (a.accountId ?? null) === (b.accountId ?? null)
  );
}

/**
 * Whether the actor's catalogue offers this model, from this account, under this provider.
 *
 * A CANDIDATE WITH NO ACCOUNT IS SATISFIED BY ANY ACCOUNT THAT SERVES IT (#458). Agents migrated
 * from OpenBot (#441) carry a reservation like `{provider:"claude-code", model:"claude-haiku-5-5"}`
 * with no `accountId`: nobody chose an account for them, and the model is offered by one or more
 * plans. Demanding an exact match with "no account" found none, and every save of such an agent was
 * refused — including one that only changed the primary model. Asking for no particular account is
 * not asking for the installation's own route; it is asking for the model, whichever account has it,
 * which is what the picker's own `optionFor` does.
 *
 * A candidate that DOES name an account still has to find that account: that is a deliberate choice
 * and guessing another one would move somebody's runs onto a plan they did not pick.
 */
export function offers(
  catalogue: OfferedCatalogue,
  candidate: { provider: string; model: string; accountId?: string | null },
): OfferedModel | null {
  const sameModel = catalogue.models.filter(
    (option) =>
      option.id === candidate.model &&
      (option.provider ?? catalogue.provider) === candidate.provider,
  );
  if (candidate.accountId !== undefined && candidate.accountId !== null)
    return (
      sameModel.find(
        (option) => (option.account?.id ?? null) === candidate.accountId,
      ) ?? null
    );
  // No account named: a model with no account (the installation's) first, then any account's.
  return sameModel.find((option) => !option.account) ?? sameModel[0] ?? null;
}

/** Resolve the configured effort, or that exact account model's published default. */
export function fallbackEffort(
  catalogue: OfferedCatalogue,
  candidate: AgentFallbackChain["order"][number],
): string | null {
  const option = offers(catalogue, candidate);
  if (!option) return null;
  if (
    candidate.reasoningEffort &&
    option.efforts?.includes(candidate.reasoningEffort)
  )
    return candidate.reasoningEffort;
  return option.defaultEffort && option.efforts?.includes(option.defaultEffort)
    ? option.defaultEffort
    : null;
}

/**
 * Checks a parsed pick against the actor's catalogue. Returns the first problem as a sentence for the
 * person, or null when everything is offered. A fallback may not repeat the primary or itself.
 */
export function checkAgentModels(
  input: AgentModelSettingsInput,
  catalogue: OfferedCatalogue,
  /**
   * Which keys this request actually asked to change (#458).
   *
   * A `PATCH` that changes only the primary model must not be refused by an old reservation: the
   * reservation is not what the person touched, and on a migrated agent it may name a model no
   * account serves any more. Absent, everything given is checked, which is what the panel's own
   * save does.
   */
  only: { model?: boolean; fallback?: boolean } = {
    model: true,
    fallback: true,
  },
): string | null {
  const primary = input.model;
  if (primary && only.model !== false) {
    const option = offers(catalogue, primary);
    if (!option)
      return "That model isn't available for this Bot. Pick another one.";
    if (primary.effort && !option.efforts?.includes(primary.effort))
      return "That model can't think at that level. Pick another one.";
  }
  /*
   * A RESERVATION THAT REPEATS THE PRIMARY IS DROPPED, NOT REFUSED (#458). Several migrated agents
   * hold the same model twice, which `checkAgentModels` used to answer with "can't repeat the Bot's
   * own model" — a sentence about a rule nobody had just broken, blocking a save about something
   * else. The stored list is cleaned where it is read (see `save` below); a list the person sent
   * with a repeat still gets the error, because that is a new mistake and not an inherited one.
   */
  const fallback = input.fallback;
  if (fallback && only.fallback !== false) {
    const seen: typeof fallback.order = [];
    for (const candidate of fallback.order) {
      const option = offers(catalogue, candidate);
      if (!option)
        return "A model in the fallback list isn't available for this Bot. Remove it or pick another.";
      if (
        candidate.reasoningEffort &&
        !option.efforts?.includes(candidate.reasoningEffort)
      )
        return "A model in the fallback list can't think at that level. Pick another one.";
      if (primary && sameCandidate(candidate, primary))
        return "The fallback list can't repeat the Bot's own model.";
      if (seen.some((entry) => sameCandidate(entry, candidate)))
        return "The fallback list can't repeat a model.";
      seen.push(candidate);
    }
  }
  return null;
}

/**
 * A stored reservation with the entries that cannot be meant removed (#458).
 *
 * TWO KINDS OF INHERITED JUNK, both from the OpenBot migration (#441):
 *  - an entry naming the Bot's own model, which the save rule refuses and which nobody would have
 *    chosen: several agents hold their primary twice;
 *  - an entry naming a model no account serves, where the model is no longer offered at all.
 *
 * This is a read of what is already stored, not a rule for what may be saved: a list the person
 * sends still goes through `checkAgentModels` and gets its error. Removing the entries here means a
 * later save about something else is not refused for them, and the run path stops trying them.
 */
export function tidyFallback(
  primary: AgentModelSettingsInput["model"] | null,
  fallback: AgentFallbackChain | null,
): AgentFallbackChain | null {
  if (!fallback) return fallback;
  const order = fallback.order.filter(
    (entry) => !primary || !sameCandidate(entry, primary),
  );
  if (order.length === fallback.order.length) return fallback;
  return order.length > 0 ? { ...fallback, order } : null;
}

/** The fallback list as the run path reads it: candidates in order, with the policy. */
export function fallbackCandidates(
  fallback: AgentFallbackChain | null | undefined,
): {
  policy: "ask" | "automatic";
  candidates: FallbackCandidate[];
} {
  return {
    policy: fallback?.policy === "auto" ? "automatic" : "ask",
    candidates: (fallback?.order ?? []).map((entry) => ({
      provider: entry.provider,
      model: entry.model,
      accountId: entry.accountId ?? null,
      effort: entry.reasoningEffort ?? null,
    })),
  };
}

export type AgentModelSettingsStore = ReturnType<
  typeof createAgentModelSettingsStore
>;

export function createAgentModelSettingsStore(database: Database) {
  /** The agent's own choice, or nulls when it has none. Read on every run, never cached. */
  /**
   * A row written through an older driver can hold a JSON value as a JSON string (double encoded).
   * Decode it here rather than trusting the column's TS type; a malformed string is treated as
   * absent, never as a reason to fail the run.
   */
  function decoded<T>(value: unknown): T | null {
    if (typeof value !== "string") return (value as T | null) ?? null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }

  async function get(agentId: string): Promise<AgentStored> {
    const [row] = await database
      .select({
        model: agentModelSettings.model,
        fallback: agentModelSettings.fallback,
      })
      .from(agentModelSettings)
      .where(eq(agentModelSettings.agentId, agentId))
      .limit(1);
    const fallback = decoded<AgentFallbackChain>(row?.fallback);
    return {
      model: decoded<AgentModelPick>(row?.model),
      fallback,
      reserve: fallback?.reserve ?? null,
    };
  }

  /** Saves the keys present in `input`; a null clears that key. Returns what is stored now. */
  async function save(
    agentId: string,
    input: AgentModelSettingsInput,
    actorId: string,
  ): Promise<AgentStored> {
    const current = await get(agentId);
    const fallback =
      "fallback" in input
        ? (input.fallback ?? null)
        : // An inherited reservation is cleaned as it is written, so a repeat of the primary
          // stops being stored from here on (#458).
          tidyFallback(current.model, current.fallback);
    /*
     * A SAVE FROM THE PANEL ENDS THE RESERVE (#609). The person chose a model or a fallback list;
     * keeping them on the account a refusal put them on would overrule that choice, and the marker
     * lives in this same value, so it goes with it.
     */
    const next: Omit<AgentStored, "reserve"> = {
      model: "model" in input ? (input.model ?? null) : current.model,
      fallback: fallback
        ? { policy: fallback.policy, order: fallback.order }
        : null,
    };
    await database
      .insert(agentModelSettings)
      .values({ agentId, ...next, updatedBy: actorId, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: agentModelSettings.agentId,
        set: { ...next, updatedBy: actorId, updatedAt: new Date() },
      });
    return { ...next, reserve: next.fallback?.reserve ?? null };
  }

  /**
   * Keep the agent on a reserve account until its blocked window resets (#609). The marker lives
   * in the fallback JSON so it survives a restart without a new table; the panel's next save
   * replaces the fallback and clears it.
   */
  async function rememberReserve(
    agentId: string,
    reserve: AgentReserveState,
  ): Promise<void> {
    const current = await get(agentId);
    const fallback: AgentFallbackChain = current.fallback ?? {
      policy: "auto",
      order: [],
    };
    const next = { ...fallback, reserve };
    await database
      .insert(agentModelSettings)
      .values({
        agentId,
        model: current.model,
        fallback: next,
        updatedBy: "fallback",
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: agentModelSettings.agentId,
        set: { fallback: next, updatedAt: new Date() },
      });
  }

  /** The reset arrived (or the reserve is gone): put the agent back on its own model. */
  async function clearReserve(agentId: string): Promise<void> {
    const current = await get(agentId);
    if (!current.fallback?.reserve) return;
    const { reserve: _reserve, ...fallback } = current.fallback;
    const next = fallback.order.length > 0 ? fallback : null;
    await database
      .update(agentModelSettings)
      .set({ fallback: next, updatedAt: new Date() })
      .where(eq(agentModelSettings.agentId, agentId));
  }

  return { get, save, rememberReserve, clearReserve };
}

/** What the table holds for one agent: a pick, a fallback list and a reserve, each null when unset. */
export type AgentStored = {
  model: AgentModelPick | null;
  fallback: AgentFallbackChain | null;
  reserve: AgentReserveState | null;
};
