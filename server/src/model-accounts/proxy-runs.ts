import type { BaseEvent } from "@ag-ui/client";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { type Observable, Observable as Stream } from "rxjs";
import { runErrorCodeEvent } from "../agents/provider-refusal";
import type { Scope } from "./pool";

/**
 * The stable code of a run that cannot reach its owner's (or the company's) AI accounts. The app shows
 * the sentence in the person's language from this code (ERR-1); the run stops with it and never falls back
 * to another account in the middle of a run, because that would change who pays without a word.
 */
export const PROXY_RUN_FAILED_CODE = "model_proxy_unavailable";
export const COMPANY_ACCOUNT_SOLO_REFUSAL =
  "Company model accounts are not available in Solo mode.";
/**
 * The sentence in the `message`, in pt-BR as the CONTAS-3c contract says: a client that shows `message`
 * as it is keeps working. A client that translates by `PROXY_RUN_FAILED_CODE` uses its own locale text.
 */
export const PROXY_RUN_FAILED_SENTENCE =
  "A conexão com as suas contas de IA caiu. Tente de novo.";

/** The turn stopped before its model because the proxy could not be brought up. */
export class ProxyRunRefusedError extends Error {
  readonly code = PROXY_RUN_FAILED_CODE;
  constructor(message = PROXY_RUN_FAILED_SENTENCE) {
    super(message);
    this.name = "ProxyRunRefusedError";
  }
}

/** How a Bot's run reports that it could not reach its model endpoint (the proxy) mid-run. */
const CONNECTION_FAILURE =
  /connection error|connection refused|econnrefused|econnreset|connection reset|socket connection was closed|connection was closed|connection closed|peer closed connection|incomplete chunked read|remoteprotocolerror|fetch failed|failed to connect|apiconnectionerror|socket hang up|server disconnected/i;

export type ProxyRunGuard = {
  /** Before a run starts: null when it may go, or the sentence to refuse it with. */
  gate: (botId: string) => Promise<string | null>;
  /** Over a run's events: a connection failure of a proxied Bot becomes the sentence. */
  mapStream: (
    stream: Observable<BaseEvent>,
    botId: string,
    /**
     * The scope that pays for this run, when the caller already knows it (a built-in run resolved
     * its account). Absent: the Bot's provisioned route, as a Hermes profile has.
     */
    scope?: Scope,
  ) => Observable<BaseEvent>;
};

/** Set once at startup, read by the copilot runtime. Empty means no Bot is proxied. */
export const proxyRunGuard: { current: ProxyRunGuard | undefined } = {
  current: undefined,
};

/**
 * A headless turn (routine, subagent, handoff, follow-up, check-in, task) runs through the same
 * pre-run gate as an HTTP `agent/run`. The gate is what starts a proxy stopped by the supervisor's
 * idle sweep before the model is called; a refusal ends the turn with the same sentence, without
 * reaching the model.
 */
export function guardedTurnRunner(runTurn: TurnRunner): TurnRunner {
  return async (input) => {
    const refusal = await proxyRunGuard.current?.gate(input.agentId);
    if (refusal) throw new ProxyRunRefusedError(refusal);
    return runTurn(input);
  };
}

export type ProxyRunAudit = {
  botId: string;
  scope: Scope;
  phase: "pre_run" | "mid_run";
  reason: string;
};

export function createProxyRunGuard(deps: {
  /** The owner's (or company's) scope for a Bot that is routed through a proxy, else undefined. */
  routeOf: (botId: string) => { ownerScope: Scope } | undefined;
  allowed?: (scope: Scope) => Promise<boolean>;
  /** True when the scope's proxy answers its health check. */
  healthy: (scope: Scope) => Promise<boolean>;
  /** Start the scope's proxy again and provision its Bots against its new address. Throws if it cannot. */
  restart: (scope: Scope) => Promise<void>;
  /** Records model.proxy_run_failed. Must not throw. */
  audit: (event: ProxyRunAudit) => Promise<void>;
  /**
   * A run that is using the scope's proxy. The returned function ends the lease; it is idempotent.
   * The supervisor keeps the proxy up while a lease is open and stops it only after the idle window.
   */
  beginRun?: (scope: Scope) => (() => void) | undefined;
}): ProxyRunGuard {
  const note = (event: ProxyRunAudit) => {
    void deps.audit(event).catch(() => undefined);
  };
  return {
    async gate(botId) {
      const route = deps.routeOf(botId);
      if (!route) return null;
      const scope = route.ownerScope;
      if (deps.allowed && !(await deps.allowed(scope)))
        return COMPANY_ACCOUNT_SOLO_REFUSAL;
      if (await deps.healthy(scope)) return null;
      try {
        await deps.restart(scope);
      } catch {
        note({ botId, scope, phase: "pre_run", reason: "proxy_not_started" });
        return PROXY_RUN_FAILED_SENTENCE;
      }
      if (await deps.healthy(scope)) return null;
      note({
        botId,
        scope,
        phase: "pre_run",
        reason: "proxy_unhealthy_after_restart",
      });
      return PROXY_RUN_FAILED_SENTENCE;
    },
    mapStream(stream, botId, scope) {
      return new Stream<BaseEvent>((subscriber) => {
        let started = false;
        const routeScope = scope ?? deps.routeOf(botId)?.ownerScope;
        let release: (() => void) | undefined;
        const startLease = () => {
          if (!release && routeScope) release = deps.beginRun?.(routeScope);
        };
        const endLease = () => {
          release?.();
          release = undefined;
        };
        const subscription = stream.subscribe({
          next: (event) => {
            startLease();
            if (String(event.type) === "RUN_STARTED") started = true;
            const message = (event as { message?: unknown }).message;
            if (
              String(event.type) === "RUN_ERROR" &&
              routeScope &&
              typeof message === "string" &&
              CONNECTION_FAILURE.test(message)
            ) {
              note({
                botId,
                scope: routeScope,
                phase: "mid_run",
                reason: "proxy_connection_failed",
              });
              // The proxy is started again now, so the next run finds it up.
              void deps.restart(routeScope).catch(() => undefined);
              if (started)
                subscriber.next(runErrorCodeEvent(PROXY_RUN_FAILED_CODE));
              subscriber.next({
                ...event,
                message: PROXY_RUN_FAILED_SENTENCE,
              } as BaseEvent);
              endLease();
              return;
            }
            if (
              String(event.type) === "RUN_FINISHED" ||
              String(event.type) === "RUN_ERROR"
            )
              endLease();
            subscriber.next(event);
          },
          error: (error) => {
            endLease();
            subscriber.error(error);
          },
          complete: () => {
            endLease();
            subscriber.complete();
          },
        });
        return () => {
          endLease();
          subscription.unsubscribe();
        };
      });
    },
  };
}
