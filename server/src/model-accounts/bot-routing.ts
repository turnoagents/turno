import type { Scope } from "./pool";

/**
 * Which pool a Bot's *default* model calls go through, for a Hermes profile. Resolution, decided when
 * the Bot's profile is provisioned:
 *   1. the Bot's owner has an account for the provider  -> the owner's proxy;
 *   2. otherwise the company has one                    -> the company's proxy;
 *   3. otherwise, or when the proxy does not come up     -> the current path (the installation's key).
 *
 * A built-in run that picked an account model does NOT use this map: it routes by the model's own
 * account, whatever its vendor (`provider-routes.ts`), so xAI, MiniMax, DeepSeek and the rest are
 * reachable from the conversation picker too. This map stays the installation-provider fallback.
 */
export const PROXY_POOL_PROVIDER: Readonly<Record<string, string>> = {
  openai: "openai-api",
  anthropic: "anthropic",
};

export type BotRoute = {
  ownerScope: Scope;
  poolProvider: string;
  baseUrl: string;
  apiKey: string;
  reason: "owner_account" | "company_account";
};

export type RouteStore = {
  list: (scope: Scope) => Promise<Array<{ provider: string }>>;
};

/**
 * `proxyFor` starts (or reuses) the scope's proxy and returns this Bot's base URL and profile token.
 * It throws when the proxy cannot come up. `audit` records a fallback; it must not throw.
 */
export function createBotRouter(options: {
  store: RouteStore;
  companyAllowed?: () => Promise<boolean>;
  proxyFor: (
    scope: Scope,
    poolProvider: string,
    botId: string,
  ) => Promise<{ baseUrl: string; token: string }>;
  audit: (event: {
    botId: string;
    ownerUserId: string | null;
    scope: Scope;
    reason: string;
  }) => Promise<void>;
  /**
   * The scope's proxy came back on another address (it restarted). Every profile that points at the old
   * address must be provisioned again, so this is called and the caller reprovisions that scope's Bots.
   */
  onProxyMoved?: (scope: Scope) => void;
}) {
  // The address each scope's proxy was last seen on, to notice when it moved.
  const lastOrigin = new Map<string, string>();
  const scopeKey = (scope: Scope) =>
    scope.kind === "company" ? "company" : `person:${scope.userId}`;
  async function hasAccount(scope: Scope, poolProvider: string) {
    return (await options.store.list(scope)).some(
      (row) => row.provider === poolProvider,
    );
  }

  async function resolve(input: {
    botId: string;
    ownerUserId: string | null;
    provider: string;
  }): Promise<BotRoute | null> {
    const poolProvider = PROXY_POOL_PROVIDER[input.provider];
    if (!poolProvider) return null;
    const candidates: Array<{ scope: Scope; reason: BotRoute["reason"] }> = [];
    if (input.ownerUserId)
      candidates.push({
        scope: { kind: "person", userId: input.ownerUserId },
        reason: "owner_account",
      });
    if (!options.companyAllowed || (await options.companyAllowed()))
      candidates.push({
        scope: { kind: "company" },
        reason: "company_account",
      });
    for (const candidate of candidates) {
      if (!(await hasAccount(candidate.scope, poolProvider))) continue;
      try {
        const proxy = await options.proxyFor(
          candidate.scope,
          poolProvider,
          input.botId,
        );
        const origin = new URL(proxy.baseUrl).origin;
        const previous = lastOrigin.get(scopeKey(candidate.scope));
        lastOrigin.set(scopeKey(candidate.scope), origin);
        if (previous !== undefined && previous !== origin)
          options.onProxyMoved?.(candidate.scope);
        return {
          ownerScope: candidate.scope,
          poolProvider,
          baseUrl: proxy.baseUrl,
          apiKey: proxy.token,
          reason: candidate.reason,
        };
      } catch {
        // The proxy the Bot needs is down: the current path, with a visible note in the audit trail.
        await options.audit({
          botId: input.botId,
          ownerUserId: input.ownerUserId,
          scope: candidate.scope,
          reason: "model_proxy_unavailable",
        });
        return null;
      }
    }
    return null;
  }

  return { resolve };
}

/**
 * Adding the first account, or removing the last one, changes which pool a Bot resolves to, so the
 * Bots that depend on that pool must be provisioned again. Any other change leaves them alone.
 */
export function accountsTransition(before: number, after: number): boolean {
  return (before === 0) !== (after === 0);
}

/**
 * Whether the company AI-account pool may be read or routed to (#437).
 *
 * In the personal edition (`edition === "personal"`), there is no company pool — the single owner's
 * accounts live in the `person` scope. In the team edition, the company pool follows `workspaceMode`
 * (`company` allows it, `solo` does not), leaving a one-person company (#204/#231) unchanged.
 */
export function companyModelAccountsAllowed(
  edition: "team" | "personal",
  workspaceMode: "solo" | "company",
): boolean {
  return edition === "team" && workspaceMode === "company";
}
