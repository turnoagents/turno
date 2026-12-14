/**
 * The per-run spending ceiling, enforced before every model request rather than after the run.
 *
 * The admission check (`runAdmissionRefusal`) stops a run that already has nothing left. This guard
 * is what stops a run that is *about* to cross the ceiling in the middle of its tool loop: the
 * built-in model is wrapped so every `doStream`/`doGenerate` reserves the remaining ceiling before
 * the request leaves and settles the provider's usage when it finishes. The next request therefore
 * sees what is in flight as well as what was spent, and two parallel requests cannot both pass.
 *
 * A guard belongs to one RUN, not to the model object or the conversation. `activateRunBudget`
 * names the run an agent is about to start; a wrapper built for an earlier run switches to the new
 * state on its next call, seeded from the ledger that run already has (`spentMicroUsd`). Subagents
 * pass the root run, so their spend comes out of the same ceiling.
 *
 * Failures are closed: a ceiling that cannot be read, or a price that is not known while a ceiling
 * is on, refuses the call instead of spending under an unknown limit. A plan subscription has no
 * dollars and never gets a guard; a call with no ceiling never asks for a price.
 */

import { type TokenUsage, tokenUsageFromAiSdkUsage } from "@ag-ui/core";
import { extractCacheTokenCounts } from "../agents/provider-options";
import { costMicroUsd, type ModelPrice } from "./prices";

/** The stable code the app translates into the spending-limit Aviso. */
export type SpendingLimitCode =
  | "spending_limit_run"
  | "spending_limit_month"
  | "spending_limit_unavailable"
  | "spending_limit_unknown_price";

export class RunBudgetExceededError extends Error {
  readonly code: SpendingLimitCode;
  /** The same code under the name a harness copies onto its RUN_ERROR. */
  readonly errorCode: SpendingLimitCode;
  readonly limitMicroUsd: number;
  readonly spentMicroUsd: number;

  constructor(
    limitMicroUsd: number,
    spentMicroUsd: number,
    code: SpendingLimitCode = "spending_limit_run",
  ) {
    super(spendingSentence(limitMicroUsd, code === "spending_limit_month"));
    this.name = "RunBudgetExceededError";
    this.code = code;
    this.errorCode = code;
    this.limitMicroUsd = limitMicroUsd;
    this.spentMicroUsd = spentMicroUsd;
  }
}

/** The ceiling could not be read. The guard refuses; it does not become “no limit”. */
export class SpendingLimitUnavailableError extends Error {
  readonly code = "spending_limit_unavailable" as const;
  readonly errorCode = "spending_limit_unavailable" as const;
  constructor() {
    super(
      "Não consegui conferir o limite de gasto agora; tente de novo. / I couldn't check the spending limit now; try again.",
    );
    this.name = "SpendingLimitUnavailableError";
  }
}

/** A ceiling is on and nobody knows the price, so the ceiling cannot be honoured. */
export class SpendingLimitUnknownPriceError extends Error {
  readonly code = "spending_limit_unknown_price" as const;
  readonly errorCode = "spending_limit_unknown_price" as const;
  readonly model: string;
  constructor(model: string) {
    super(
      `Não sei o preço do modelo ${model}, então não consigo respeitar o limite de gasto. Peça a um administrador para escolher outro modelo ou tirar o limite. / I don't know the price of model ${model}, so I can't keep to the spending limit. Ask an admin to choose another model or remove the limit.`,
    );
    this.name = "SpendingLimitUnknownPriceError";
    this.model = model;
  }
}

/** The sentence a person reads for a ceiling, before the app translates the code. */
export function spendingSentence(limitMicroUsd: number, month = false): string {
  const usd = usdText(limitMicroUsd);
  return month
    ? `This task stopped because it reached this month's spending limit of ${usd}. Ask an admin to raise the limit, or try again with a smaller request.`
    : `This task stopped because it reached its spending limit of ${usd}. Ask an admin to raise the limit, or try again with a smaller request.`;
}

/** An amount below a cent keeps its meaning instead of becoming “US$ 0.00”. */
export function usdText(microUsd: number): string {
  if (microUsd > 0 && microUsd < 10_000) return "less than US$ 0.01";
  return `US$ ${(microUsd / 1_000_000).toFixed(2)}`;
}

/** What one model call reported, mapped to the price helper's shape. */
function billable(usage: unknown): {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
} | null {
  if (!usage || typeof usage !== "object") return null;
  const entry = usage as {
    inputTokens?: {
      total?: unknown;
      noCache?: unknown;
      cacheRead?: unknown;
      cacheWrite?: unknown;
    };
    outputTokens?: { total?: unknown; text?: unknown; reasoning?: unknown };
    inputTokensTotal?: unknown;
    outputTokensTotal?: unknown;
    cachedInputTokens?: unknown;
    cacheWriteInputTokens?: unknown;
  };
  const number = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const { cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite } =
    extractCacheTokenCounts(usage);
  const inputTotal =
    number(entry.inputTokens?.total) ??
    number(entry.inputTokensTotal) ??
    (entry.inputTokens
      ? (number(entry.inputTokens.noCache) ?? 0) +
        (cacheRead ?? 0) +
        (cacheWrite ?? 0)
      : undefined);
  const outputTotal =
    number(entry.outputTokens?.total) ??
    number(entry.outputTokensTotal) ??
    (entry.outputTokens
      ? (number(entry.outputTokens.text) ?? 0) +
        (number(entry.outputTokens.reasoning) ?? 0)
      : undefined);
  if (inputTotal === undefined && outputTotal === undefined) return null;
  return {
    ...(inputTotal === undefined ? {} : { inputTokens: inputTotal }),
    ...(outputTotal === undefined ? {} : { outputTokens: outputTotal }),
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  };
}

/**
 * The price table's provider key for the surface the AI SDK reports. `openai.chat` and
 * `openai.responses` are both OpenAI's price row; `anthropic.messages` is Anthropic's. A provider
 * without a dot is already a vendor.
 */
export function priceProvider(provider: string): string {
  const dot = provider.indexOf(".");
  return dot > 0 ? provider.slice(0, dot) : provider;
}

export type RunBudgetSetup = {
  /** The ceiling in micro-dollars, or null when this Bot has no per-run limit. */
  limitMicroUsd: () => Promise<number | null>;
  /** What the run already spent in the ledger, so a resumed run does not start at zero. */
  spentMicroUsd?: (runId: string | undefined) => Promise<number>;
  priceFor: (provider: string, model: string) => Promise<ModelPrice | null>;
  /** The Bot this guard belongs to; `activateRunBudget` uses it to find a subagent's root run. */
  agentId?: string;
  /**
   * The id of the run these model calls belong to. Every run has its own, so two runs of one Bot,
   * in two conversations or two sends to the same one, never share a guard (#348 R3/L3).
   */
  runId?: string;
};

type ModelLike = {
  doStream?: (params: unknown) => Promise<unknown>;
  doGenerate?: (params: unknown) => Promise<unknown>;
  provider?: string;
  modelId?: string;
  specificationVersion?: string;
};

type GuardState = {
  limit?: number | null;
  spent: number;
  inFlight: number;
  seeded: boolean;
  price?: ModelPrice | null;
  priceKey?: string;
  /** The last call's actual cost, used as the next call's reservation. */
  estimate: number;
};

/**
 * What each run's own model calls used, as the guard saw them. A headless turn whose terminal event
 * carries no usage (a subagent's, #348 r5) is recorded from here instead, so no paid call goes
 * unwritten. Taken once at the end of the turn, which also frees it.
 */
const usedByRun = new Map<string, TokenUsage[]>();

/** What the guard saw this run's own calls use, removed as it is read. */
export function takeRunUsage(runId: string): TokenUsage[] {
  const used = usedByRun.get(runId) ?? [];
  usedByRun.delete(runId);
  return used;
}

/** A run that spends from another run's ceiling (a subagent from its root run's): own id → root. */
const rootRun = new Map<string, string>();
const guards = new Map<string, GuardState>();

const runSlot = (agentId: string, runId: string) => `${agentId}\u0000${runId}`;

/** The run whose ceiling this wrapper's calls are held against, or undefined when none is known. */
function budgetRunOf(setup: RunBudgetSetup): string | undefined {
  if (!setup.runId) return undefined;
  return (
    (setup.agentId
      ? rootRun.get(runSlot(setup.agentId, setup.runId))
      : undefined) ?? setup.runId
  );
}

/**
 * Called by the one admission check. A run spends from its own ceiling unless the admission names
 * another (`budgetRunId`, a subagent's root run), which is remembered against the run's own id.
 * Nothing about another run is touched: a second send to the same conversation keeps the first's.
 */
export function activateRunBudget(
  agentId: string,
  runId: string | null | undefined,
  budgetRunId: string | null | undefined,
): void {
  if (runId && budgetRunId && budgetRunId !== runId)
    rootRun.set(runSlot(agentId, runId), budgetRunId);
}

/** The run state for this wrapper: its run's, or a private one when the run has no id. */
function stateFor(setup: RunBudgetSetup, fallbackKey: string): GuardState {
  const key = budgetRunOf(setup) ?? fallbackKey;
  let state = guards.get(key);
  if (!state) {
    state = { spent: 0, inFlight: 0, seeded: false, estimate: 0 };
    guards.set(key, state);
  }
  return state;
}

function isModel(value: unknown): value is ModelLike {
  if (!value || typeof value !== "object") return false;
  const model = value as ModelLike;
  return (
    typeof model.doStream === "function" ||
    typeof model.doGenerate === "function"
  );
}

/**
 * Wrap one resolved model so its calls are held against the ceiling. A name is returned unchanged:
 * the caller resolves it first (a built-in run always does; see `builtInAgentConfiguration`).
 */
export function withRunBudget<T>(model: T, setup: RunBudgetSetup): T {
  if (!isModel(model)) return model;
  const base = model as ModelLike;
  const fallbackKey = `private:${crypto.randomUUID()}`;
  // The exact surface (`anthropic.messages`): the price store tries it, then the vendor, the same
  // lookup the ledger makes, so a price an administrator set for the surface counts here too.
  const surface = base.provider ?? "unknown";
  const provider = priceProvider(surface);
  const modelName = base.modelId ?? "unknown";

  const state = () => stateFor(setup, fallbackKey);
  /**
   * What this run's own finished calls used. A refusal carries it, so a run the ceiling ends still
   * records the steps it paid for (#348 L1). Per wrapper, not per guard: a subagent's calls are its
   * own run's, and the root's refusal must not count them twice.
   */
  const used: TokenUsage[] = [];
  const withUsage = (error: unknown) => {
    if (error && typeof error === "object" && used.length > 0)
      Object.assign(error, { usage: [...used] });
    return error;
  };

  const loadLimit = async (current: GuardState) => {
    if (current.limit !== undefined) return current.limit;
    try {
      current.limit = await setup.limitMicroUsd();
    } catch {
      throw new SpendingLimitUnavailableError();
    }
    return current.limit;
  };

  const seed = async (current: GuardState) => {
    if (current.seeded) return;
    try {
      current.spent = setup.spentMicroUsd
        ? await setup.spentMicroUsd(budgetRunOf(setup))
        : 0;
    } catch {
      throw new SpendingLimitUnavailableError();
    }
    current.seeded = true;
  };

  const loadPrice = async (current: GuardState) => {
    const key = `${provider}/${modelName}`;
    if (current.priceKey === key) return current.price;
    try {
      current.price = await setup.priceFor(surface, modelName);
    } catch {
      current.price = null;
    }
    current.priceKey = key;
    return current.price;
  };

  const before = async (): Promise<{ state: GuardState; reserved: number }> => {
    try {
      return await admit();
    } catch (error) {
      throw withUsage(error);
    }
  };

  const admit = async (): Promise<{ state: GuardState; reserved: number }> => {
    const current = state();
    const ceiling = await loadLimit(current);
    await seed(current);
    if (ceiling === null) return { state: current, reserved: 0 };
    if (current.spent >= ceiling)
      throw new RunBudgetExceededError(ceiling, current.spent);
    const price = await loadPrice(current);
    if (price === null) throw new SpendingLimitUnknownPriceError(modelName);
    const free = ceiling - current.spent - current.inFlight;
    if (free <= 0) throw new RunBudgetExceededError(ceiling, current.spent);
    // The first call has no estimate and reserves what is left. After it, the last step's cost is
    // the estimate: a second step that could not fit another like it is refused before it leaves.
    const reserved =
      current.estimate > 0 ? Math.min(current.estimate, free) : free;
    if (current.estimate > 0 && free < current.estimate)
      throw new RunBudgetExceededError(ceiling, current.spent);
    current.inFlight += reserved;
    return { state: current, reserved };
  };

  const settle = async (
    current: GuardState,
    reserved: number,
    usage: unknown,
  ) => {
    current.inFlight = Math.max(0, current.inFlight - reserved);
    const token = billable(usage);
    if (!token) return;
    const entry = tokenUsageFromAiSdkUsage(
      {
        inputTokens: token.inputTokens,
        outputTokens: token.outputTokens,
        totalTokens: (token.inputTokens ?? 0) + (token.outputTokens ?? 0),
        inputTokenDetails: {
          cacheReadTokens: token.cacheReadTokens,
          cacheWriteTokens: token.cacheWriteTokens,
        },
      },
      { provider: surface, model: modelName },
    );
    if (entry) {
      used.push(entry);
      if (setup.runId) {
        const list = usedByRun.get(setup.runId) ?? [];
        list.push(entry);
        usedByRun.set(setup.runId, list);
      }
    }
    const price = await loadPrice(current);
    if (!price) return;
    const cost = costMicroUsd(price, token);
    if (cost !== null) {
      current.spent += cost;
      current.estimate = cost;
    }
  };

  const wrapStream = (
    result: unknown,
    current: GuardState,
    reserved: number,
  ) => {
    if (!result || typeof result !== "object") {
      void settle(current, reserved, undefined);
      return result;
    }
    const stream = (result as { stream?: unknown }).stream;
    if (!stream || typeof stream !== "object") {
      void settle(current, reserved, undefined);
      return result;
    }
    // Settle exactly once: on the finish part, or else when the stream ends, errors or is cancelled,
    // so a reservation is never held by a call that failed half-way (#348 R4).
    let settled = false;
    const once = async (usage: unknown) => {
      if (settled) return;
      settled = true;
      await settle(current, reserved, usage);
    };
    const reader = (stream as ReadableStream<unknown>).getReader();
    const tapped = new ReadableStream<unknown>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            await once(undefined);
            controller.close();
            return;
          }
          if (
            value &&
            typeof value === "object" &&
            (value as { type?: unknown }).type === "finish"
          )
            await once((value as { usage?: unknown }).usage);
          controller.enqueue(value);
        } catch (error) {
          await once(undefined);
          controller.error(error);
        }
      },
      async cancel(reason) {
        await once(undefined);
        await reader.cancel(reason);
      },
    });
    return { ...(result as object), stream: tapped };
  };

  return new Proxy(model as object, {
    get(target, property, receiver) {
      if (property === "doStream") {
        return async (params: unknown) => {
          const { state: current, reserved } = await before();
          let result: unknown;
          try {
            result = await (
              base.doStream as (p: unknown) => Promise<unknown>
            ).call(target, params);
          } catch (error) {
            // Nothing was billed: give the reservation back so a retry is not refused (#348 R4).
            await settle(current, reserved, undefined);
            throw error;
          }
          return wrapStream(result, current, reserved);
        };
      }
      if (property === "doGenerate") {
        return async (params: unknown) => {
          const { state: current, reserved } = await before();
          let result: unknown;
          try {
            result = await (
              base.doGenerate as (p: unknown) => Promise<unknown>
            ).call(target, params);
          } catch (error) {
            await settle(current, reserved, undefined);
            throw error;
          }
          await settle(
            current,
            reserved,
            (result as { usage?: unknown })?.usage,
          );
          return result;
        };
      }
      return Reflect.get(target, property, receiver);
    },
  }) as T;
}

/** Forget a run's state once it is over. A subagent's run only drops its link to the root's. */
export function releaseRunBudget(agentId: string, runId: string): void {
  const slot = runSlot(agentId, runId);
  if (rootRun.has(slot)) rootRun.delete(slot);
  else guards.delete(runId);
}
