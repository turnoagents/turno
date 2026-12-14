import type { BaseEvent, RunAgentInput } from "@ag-ui/client";
import { RunBuiltAgent } from "@openbot/toolkit/chat-runtime/agents";
import { finalize, Observable, type Subscription } from "rxjs";
import { type FallbackCandidate, mayOfferFallback } from "./fallback-chain";
import type { RefusalCode } from "./provider-refusal";

/**
 * The fallback list one run may use, as the run path reads it: `automatic` switches by itself,
 * `ask` never switches (the person confirms in the conversation first, a later step).
 */
// Declared beside the candidates so the channel layer can name it without importing the run path.
export type { RunFallback } from "./fallback-chain";

import type { RunFallback } from "./fallback-chain";
import { sanitizeProviderError } from "./reserve-lifecycle";

/** Event names the run path emits itself; everything else counts as work the model has done. */
const OWN_EVENTS = new Set([
  "RUN_STARTED",
  "RUN_ERROR",
  "RUN_FINISHED",
  "CUSTOM",
]);

/**
 * The choice a switched-to candidate runs on: its model, and its effort when its own entry names
 * one. Without an effort the model thinks at its own default.
 */
export function fallbackRunChoice(candidate: FallbackCandidate): {
  model: string;
  listed: true;
  effort?: string;
} {
  return {
    model: candidate.model,
    listed: true,
    ...(candidate.effort ? { effort: candidate.effort } : {}),
  };
}

/** Set when the switch happens, so a client can say which model answered from there on. */
export const MODEL_FALLBACK_EVENT = "openbot.model_fallback";

/** The provider's own refusal, as the switch records it for the person and the reserve. */
export type FallbackRefusal = {
  message?: string;
  providerName?: string;
  resetsAtMs?: number;
};
/** Set when a refusal is offered instead of switched: the person decides in the conversation. */
export const MODEL_OFFER_EVENT = "openbot.model_offer";

/**
 * Runs the first attempt, and, when it is refused before the model did anything the person can see,
 * runs the next candidate instead. Refused means a stable refusal code on the run's error. The
 * rule is `mayOfferFallback`: only a code the Bot may switch on, and only before output or a tool
 * call has left, so a switch never repeats work that already happened.
 *
 * `attempt(candidate)` runs one try: `null` is the Bot's own model, a candidate is the next one.
 * `plan()` is read when a run ends in error, not before the first try, because the first try is what
 * decides which candidates this run has.
 */
export function runWithFallback(options: {
  attempt(candidate: FallbackCandidate | null): Observable<BaseEvent>;
  plan(): RunFallback | undefined;
  onSwitch?(
    from: FallbackCandidate | null,
    to: FallbackCandidate,
    code: RefusalCode,
    refusal?: FallbackRefusal,
  ): void;
}): Observable<BaseEvent> {
  return new Observable<BaseEvent>((subscriber) => {
    let subscription: Subscription | undefined;
    let next = 0;
    // While an offer is being stored, the attempt's own completion must not close the stream first.
    let offering = false;
    let current: FallbackCandidate | null = null;

    const attemptOnce = (
      candidate: FallbackCandidate | null,
      restarted: boolean,
    ) => {
      current = candidate;
      let effects = false;
      let code: RefusalCode | undefined;
      let heldCode: BaseEvent | undefined;
      let refusal: FallbackRefusal | undefined;
      subscription = options.attempt(candidate).subscribe({
        next: (event) => {
          const type = String(event.type);
          if (type === "RUN_STARTED" && restarted) return;
          if (
            type === "CUSTOM" &&
            (event as { name?: unknown }).name === "openbot.error"
          ) {
            const value = (
              event as {
                value?: {
                  code?: unknown;
                  providerName?: unknown;
                  resetsAtMs?: unknown;
                };
              }
            ).value;
            code =
              typeof value?.code === "string"
                ? (value.code as RefusalCode)
                : undefined;
            refusal = {
              ...(typeof value?.providerName === "string"
                ? { providerName: value.providerName }
                : {}),
              ...(typeof value?.resetsAtMs === "number"
                ? { resetsAtMs: value.resetsAtMs }
                : {}),
            };
            heldCode = event;
            return;
          }
          if (type === "RUN_ERROR") {
            const planned = options.plan();
            /*
             * A PLAN REFUSAL TAKES THE ACCOUNT FAILOVER (#553), even when the Bot has a fallback
             * list of its own: that list is not allowed to answer a plan refusal, while the same
             * model on another account is exactly the remedy. The account plan travels beside the
             * Bot's list as `planRefusal`.
             */
            const run =
              code === "provider_model_not_in_plan"
                ? (planned?.planRefusal ?? planned)
                : planned;
            // #621: the account that refused is benched before the next attempt or the end.
            if (code) run?.failed?.(current, code);
            const to = run?.candidates[next];
            /*
             * The account failover may answer a plan refusal (#553); every other plan cannot, and
             * `mayOfferFallback` still gates the code and the effects.
             */
            const allowPlanRefusal =
              run?.onlyFor?.includes("provider_model_not_in_plan") === true;
            if (
              run?.policy === "ask" &&
              run.offer &&
              to !== undefined &&
              code !== undefined &&
              (!run.onlyFor || run.onlyFor.includes(code)) &&
              mayOfferFallback(code, effects, allowPlanRefusal)
            ) {
              // Ask: the offer is stored, nothing switches, and this run ends with the refusal as it is.
              const offer = run.offer;
              const reason = code;
              offering = true;
              subscription?.unsubscribe();
              Promise.resolve(offer(to, reason))
                .catch(() => undefined)
                .then(() => {
                  if (heldCode) subscriber.next(heldCode);
                  subscriber.next({
                    type: "CUSTOM",
                    name: MODEL_OFFER_EVENT,
                    value: {
                      provider: to.provider,
                      model: to.model,
                      accountId: to.accountId,
                      ...(to.label ? { label: to.label } : {}),
                      ...(to.accountLabel
                        ? { accountLabel: to.accountLabel }
                        : {}),
                      effort: to.effort ?? null,
                      reason,
                    },
                  } as unknown as BaseEvent);
                  subscriber.next(event);
                  subscriber.complete();
                });
              return;
            }
            if (
              run?.policy === "automatic" &&
              to !== undefined &&
              code !== undefined &&
              (!run.onlyFor || run.onlyFor.includes(code)) &&
              mayOfferFallback(code, effects, allowPlanRefusal)
            ) {
              next += 1;
              run.notify?.(to, code);
              options.onSwitch?.(current, to, code, {
                ...refusal,
                ...(typeof (event as { message?: unknown }).message === "string"
                  ? {
                      message: (event as unknown as { message: string })
                        .message,
                    }
                  : {}),
              });
              subscription?.unsubscribe();
              const safeMessage = sanitizeProviderError(refusal?.message);
              subscriber.next({
                type: "CUSTOM",
                name: MODEL_FALLBACK_EVENT,
                value: {
                  provider: to.provider,
                  model: to.model,
                  accountId: to.accountId,
                  ...(to.label ? { label: to.label } : {}),
                  ...(to.accountLabel ? { accountLabel: to.accountLabel } : {}),
                  effort: to.effort ?? null,
                  reason: code,
                  ...(safeMessage ? { message: safeMessage } : {}),
                  ...(refusal?.providerName
                    ? { providerName: refusal.providerName }
                    : {}),
                  ...(refusal?.resetsAtMs
                    ? { resetsAtMs: refusal.resetsAtMs }
                    : {}),
                },
              } as unknown as BaseEvent);
              attemptOnce(to, true);
              return;
            }
          }
          if (heldCode) {
            subscriber.next(heldCode);
            heldCode = undefined;
          }
          if (
            !OWN_EVENTS.has(type) &&
            (type.startsWith("TEXT_MESSAGE") || type.startsWith("TOOL_CALL"))
          )
            effects = true;
          subscriber.next(event);
        },
        error: (error: unknown) => subscriber.error(error),
        complete: () => {
          if (!offering) subscriber.complete();
        },
      });
    };

    attemptOnce(null, false);
    return () => subscription?.unsubscribe();
  });
}

/**
 * A built Bot whose run may switch to the next model in its list. Only `run` changes: the stop,
 * the per-run record and the build itself are the toolkit's, so a stop still reaches the attempt
 * that is running.
 */
/** What the Bot's run reads and writes for its own switching: the plan, the try in progress, its end. */
export type RunFallbackHooks = {
  plan(runId: string): RunFallback | undefined;
  select(runId: string, candidate: FallbackCandidate | null): void;
  release(runId: string): void;
  onSwitch?(
    from: FallbackCandidate | null,
    to: FallbackCandidate,
    code: RefusalCode,
    refusal?: FallbackRefusal,
  ): void;
};

export class RunBuiltAgentWithFallback extends RunBuiltAgent {
  private hooks: RunFallbackHooks;

  /** The hooks ride on the identity so the toolkit's constructor keeps its three arguments. */
  constructor(
    identity: {
      agentId: string;
      description: string;
      fallbacks: RunFallbackHooks;
    },
    whole: ConstructorParameters<typeof RunBuiltAgent>[1],
    build: ConstructorParameters<typeof RunBuiltAgent>[2],
  ) {
    super(
      { agentId: identity.agentId, description: identity.description },
      whole,
      build,
    );
    this.hooks = identity.fallbacks;
  }

  /**
   * The runtime clones an agent before every run, and the toolkit's clone copies only the fields it
   * knows, so the hooks have to be carried here. They point at the same maps as the original, so a
   * clone's run reads the plan and the choices its own build recorded.
   */
  override clone(): RunBuiltAgentWithFallback {
    const cloned = super.clone() as RunBuiltAgentWithFallback;
    cloned.hooks = this.hooks;
    return cloned;
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    return runWithFallback({
      attempt: (candidate) => {
        this.hooks.select(input.runId, candidate);
        return super.run(input);
      },
      plan: () => this.hooks.plan(input.runId),
      ...(this.hooks.onSwitch ? { onSwitch: this.hooks.onSwitch } : {}),
    }).pipe(finalize(() => this.hooks.release(input.runId)));
  }
}
