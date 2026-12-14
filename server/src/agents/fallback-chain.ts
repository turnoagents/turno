/**
 * The part of a model catalogue this file reads. Declared here rather than imported, so the agent
 * routes (which app tests import) do not pull the run path and its model clients into the app's
 * type check. A full `ModelCatalogue` satisfies it.
 */
type CatalogueModels = {
  provider: string;
  models: ReadonlyArray<{
    id: string;
    provider?: string;
    account?: { id: string } | null;
    efforts?: readonly string[];
  }>;
};

import type { RefusalCode } from "./provider-refusal";

/** A candidate refers to an account the requesting actor can actually see. */
export type FallbackCandidate = {
  provider: string;
  model: string;
  accountId: string | null;
  /** The effort that model thinks at, when its panel entry names one. Absent: its own default. */
  effort?: string | null;
  /** What the person sees the model called, when this came from their catalogue. */
  label?: string;
  /** The connected account's own label, for the notice a billing switch writes. */
  accountLabel?: string;
};

export type FallbackChain = {
  policy: "ask" | "automatic";
  candidates: FallbackCandidate[];
};

/** Validate against this actor's catalogue, not a deployment-wide list of model names. */
export function validateFallbackChain(
  chain: FallbackChain,
  catalogue: CatalogueModels,
): boolean {
  if (!chain || typeof chain !== "object") return false;
  if (chain.policy !== "ask" && chain.policy !== "automatic") return false;
  if (!Array.isArray(chain.candidates) || chain.candidates.length > 10)
    return false;
  const seen = new Set<string>();
  for (const candidate of chain.candidates) {
    if (
      !candidate ||
      typeof candidate.model !== "string" ||
      !candidate.model ||
      typeof candidate.provider !== "string" ||
      !candidate.provider ||
      !(
        candidate.accountId === null ||
        (typeof candidate.accountId === "string" &&
          candidate.accountId.length > 0)
      ) ||
      !(
        candidate.effort === undefined ||
        candidate.effort === null ||
        (typeof candidate.effort === "string" && candidate.effort.length > 0)
      )
    )
      return false;
    const key = JSON.stringify([
      candidate.provider,
      candidate.model,
      candidate.accountId,
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    if (
      !catalogue.models.some(
        (option) =>
          option.id === candidate.model &&
          (option.provider ?? catalogue.provider) === candidate.provider &&
          (option.account?.id ?? null) === candidate.accountId &&
          (!candidate.effort || !!option.efforts?.includes(candidate.effort)),
      )
    )
      return false;
  }
  return true;
}

/** A refusal is eligible only before output or tool effects have happened. */
export function mayOfferFallback(
  code: RefusalCode,
  effectsStarted: boolean,
  /**
   * The run's own list explicitly answers this refusal (#553). The account failover sets it for a
   * plan refusal, because the same model on another account is exactly the remedy; an agent's own
   * fallback list does not, so the #381 R03 rule stays as it was for it.
   */
  allowPlanRefusal = false,
): boolean {
  /*
   * A PLAN REFUSAL IS ABOUT THIS MODEL, NOT THIS CREDENTIAL (#381 R03). It was missing from this
   * list, so the automatic chain treated it as switchable, moved to the next candidate, and the
   * refusal the person finally saw was the NEXT attempt's — usually `provider_unavailable`, whose
   * sentence says "try again". The same model is refused the same way however many times it is
   * asked, so there is nothing to retry and nothing to switch for on its behalf: the row that
   * answers is the one that says which model to pick instead.
   *
   * The account failover is the exception (#553): another account that serves the same model is
   * not "another model on a guess", and the plan refusal the second account gives is still the
   * right one if it also refuses. It opts in through `allowPlanRefusal`, never through the code.
   */
  return (
    !effectsStarted &&
    (code === "provider_key_rejected" ||
      code === "provider_sign_in_rejected" ||
      code === "provider_out_of_credit" ||
      code === "provider_rate_limited" ||
      code === "provider_model_unavailable" ||
      code === "provider_unavailable" ||
      (allowPlanRefusal && code === "provider_model_not_in_plan"))
  );
}

export type FallbackAttempt<T> =
  | { ok: true; value: T }
  | { ok: false; code: RefusalCode; effectsStarted: boolean };

/** The caller supplies the real run and approval mechanism; this never suppresses thrown errors. */
export async function runFallbackChain<T>(input: {
  initial: FallbackAttempt<T>;
  chain: FallbackChain;
  attempt(candidate: FallbackCandidate): Promise<FallbackAttempt<T>>;
  ask(candidate: FallbackCandidate, failure: RefusalCode): Promise<boolean>;
}): Promise<FallbackAttempt<T>> {
  if (input.chain.policy !== "ask" && input.chain.policy !== "automatic")
    throw new Error("Invalid fallback policy.");
  let result = input.initial;
  for (const candidate of input.chain.candidates) {
    if (result.ok || !mayOfferFallback(result.code, result.effectsStarted))
      break;
    if (
      input.chain.policy === "ask" &&
      !(await input.ask(candidate, result.code))
    )
      break;
    result = await input.attempt(candidate);
  }
  return result;
}

/** How one run may fall back: the policy, the ordered candidates and, for `ask`, how to store the offer. */
export type RunFallback = {
  policy: "ask" | "automatic";
  candidates: FallbackCandidate[];
  /**
   * The refusals this plan may answer. Absent: every code `mayOfferFallback` allows. The account
   * failover for a billing refusal sets this, so a spent card moves accounts but a plan refusal
   * does not silently change the model the person chose (#558).
   */
  onlyFor?: readonly RefusalCode[];
  /**
   * With `ask`, stores the offer for the person to answer in the conversation. Bound by the choice that
   * built the plan, so it knows the person and the conversation.
   */
  offer?: (candidate: FallbackCandidate, reason: RefusalCode) => Promise<void>;
  /**
   * Told after an automatic switch, bound by the choice that built the plan (#553). The headless
   * surfaces (a routine, a handoff) read the sentence it leaves for the thread and put it before
   * the reply; the browser draws its own from the switch event.
   */
  notify?: (candidate: FallbackCandidate, reason: RefusalCode) => void;
  /**
   * Told about the attempt that was refused, before the next one is offered or run (#621). A credit
   * refusal uses this to bench the spent account, so the next run does not read a stale pool status
   * and try it again. `null` is the Bot's own model, whose account the plan knows.
   */
  failed?: (candidate: FallbackCandidate | null, reason: RefusalCode) => void;
  /**
   * The account failover to use instead, for a plan refusal (#553). An agent's own list does not
   * answer a plan refusal (`mayOfferFallback`), but the same model on another account does; when an
   * agent list exists, this keeps that list for every other refusal and the account list for this one.
   */
  planRefusal?: RunFallback;
};
