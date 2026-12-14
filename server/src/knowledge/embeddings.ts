import type { KnowledgeBase } from "../db/schema";
import type { Scope } from "../model-accounts/pool";
import {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_EMBEDDING_PROVIDER,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODELS,
} from "./config";

export type EmbeddingAccount = {
  id: string;
  provider: string;
  label: string;
  kind: string;
  status: string;
};

export type EmbeddingProxy = {
  token: string;
  baseUrlFor: (provider: string) => string;
};

export type EmbeddingUsage = {
  base: KnowledgeBase;
  provider: string;
  model: string;
  inputTokens: number;
  accountId: string | null;
  accountLabel: string | null;
};

export type KnowledgeEmbeddingsDeps = {
  /** The pool metadata of the base's owner (person or company). */
  accountsFor: (scope: Scope) => Promise<EmbeddingAccount[]>;
  /** The profile proxy that attaches the account's key; the key never reaches this process. */
  proxyFor: (scope: Scope) => Promise<EmbeddingProxy>;
  /** Written to `model_calls`/`model_cost_daily` as `knowledge:<base id>`. */
  recordUsage: (usage: EmbeddingUsage) => Promise<void>;
  /** Batching keeps one request under the provider's limit and memory bounded. */
  batchSize?: number;
  fetch?: typeof fetch;
};

export class EmbeddingUnavailableError extends Error {
  constructor(
    readonly code:
      | "no_account"
      | "provider_unavailable"
      | "invalid_response"
      | "dimension_mismatch",
    message?: string,
  ) {
    super(message ?? code);
  }
}

function scopeOf(base: KnowledgeBase): Scope {
  return base.ownerType === "company"
    ? { kind: "company" }
    : { kind: "person", userId: base.ownerUserId ?? "" };
}

function embeddingProviderFor(
  accounts: readonly EmbeddingAccount[],
): { provider: string; model: string } | null {
  for (const account of accounts) {
    if (account.kind !== "api_key") continue;
    if (account.status !== "ok") continue;
    if (!(account.provider in EMBEDDING_MODELS)) continue;
    return {
      provider: account.provider,
      model: EMBEDDING_MODELS[account.provider] ?? DEFAULT_EMBEDDING_MODEL,
    };
  }
  return null;
}

/**
 * The model this base is pinned to, choosing one on first use.
 *
 * The choice is stored on the base, never re-derived on every call: a base whose chunks were
 * written with one model cannot be searched with another model's vectors. A later account change
 * is a reindex, not a silent switch.
 */
export async function chooseEmbeddingModel(
  base: KnowledgeBase,
  accounts: readonly EmbeddingAccount[],
): Promise<{ provider: string; model: string } | null> {
  if (base.embeddingProvider && base.embeddingModel) {
    const stillThere = accounts.some(
      (account) =>
        account.provider === base.embeddingProvider &&
        account.kind === "api_key" &&
        account.status === "ok",
    );
    if (stillThere) {
      return {
        provider: base.embeddingProvider,
        model: base.embeddingModel,
      };
    }
    return null;
  }
  return embeddingProviderFor(accounts);
}

function decodeHeaderValue(value: string | null): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function accountIdFromHeader(response: Response): string | null {
  const raw = decodeHeaderValue(response.headers.get("x-openbot-account-id"));
  /*
   * `model_calls.account_id` is a uuid. The proxy's account id is a pool entry id, which is not
   * guaranteed to be one; a non-uuid is kept out rather than making the cost write fail. The label
   * and the source still name who paid.
   */
  return raw &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
    ? raw
    : null;
}

function usageFromHeaders(response: Response): number | null {
  const raw = response.headers.get("x-openbot-usage");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { promptTokens?: unknown };
    return typeof parsed.promptTokens === "number" ? parsed.promptTokens : null;
  } catch {
    return null;
  }
}

export function createKnowledgeEmbeddings(deps: KnowledgeEmbeddingsDeps) {
  const fetchImpl = deps.fetch ?? fetch;
  const batchSize = Math.max(1, Math.min(128, deps.batchSize ?? 64));

  return {
    /**
     * Embeds every text with the base's own account.
     *
     * Throws `EmbeddingUnavailableError` when there is no usable account or the proxy cannot serve
     * the model; the ingestion then writes the passages without vectors and the base says lexical
     * only. It never falls back to another scope's account: a personal base never spends the
     * company's provider relationship, and the company's base never spends a person's.
     */
    async embed(
      base: KnowledgeBase,
      texts: readonly string[],
    ): Promise<{ vectors: number[][]; provider: string; model: string }> {
      if (texts.length === 0) {
        return { vectors: [], provider: "", model: "" };
      }
      const scope = scopeOf(base);
      if (scope.kind === "person" && !scope.userId) {
        throw new EmbeddingUnavailableError("no_account");
      }
      const accounts = await deps.accountsFor(scope);
      const chosen = await chooseEmbeddingModel(base, accounts);
      if (!chosen) throw new EmbeddingUnavailableError("no_account");

      let proxy: EmbeddingProxy;
      try {
        proxy = await deps.proxyFor(scope);
      } catch {
        throw new EmbeddingUnavailableError("provider_unavailable");
      }
      const url = `${proxy.baseUrlFor(chosen.provider).replace(/\/+$/, "")}/embeddings`;
      const output: number[][] = [];

      for (let start = 0; start < texts.length; start += batchSize) {
        const batch = texts.slice(start, start + batchSize);
        const body: Record<string, unknown> = {
          model: chosen.model,
          input: batch,
        };
        /*
         * OpenAI's v3 models accept a smaller output; Mistral's `mistral-embed` is 1024 by
         * construction and refuses the field. The column is 1024 either way.
         */
        if (chosen.provider === DEFAULT_EMBEDDING_PROVIDER) {
          body.dimensions = EMBEDDING_DIMENSIONS;
        }

        let response: Response;
        try {
          response = await fetchImpl(url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${proxy.token}`,
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(120_000),
          });
        } catch {
          throw new EmbeddingUnavailableError("provider_unavailable");
        }

        if (!response.ok) {
          await response.body?.cancel();
          throw new EmbeddingUnavailableError("provider_unavailable");
        }

        let payload: {
          data?: Array<{ embedding?: unknown }>;
          usage?: { prompt_tokens?: unknown };
        };
        try {
          payload = (await response.json()) as typeof payload;
        } catch {
          throw new EmbeddingUnavailableError("invalid_response");
        }
        const vectors = Array.isArray(payload.data) ? payload.data : [];
        if (vectors.length !== batch.length) {
          throw new EmbeddingUnavailableError("invalid_response");
        }
        for (const item of vectors) {
          if (
            !Array.isArray(item.embedding) ||
            item.embedding.length !== EMBEDDING_DIMENSIONS ||
            item.embedding.some((value) => typeof value !== "number")
          ) {
            throw new EmbeddingUnavailableError("dimension_mismatch");
          }
          output.push(item.embedding as number[]);
        }

        const headerTokens = usageFromHeaders(response);
        const bodyTokens =
          typeof payload.usage?.prompt_tokens === "number"
            ? payload.usage.prompt_tokens
            : null;
        const inputTokens = headerTokens ?? bodyTokens;
        if (inputTokens !== null && inputTokens >= 0) {
          await deps
            .recordUsage({
              base,
              provider: chosen.provider,
              model: chosen.model,
              inputTokens,
              accountId: accountIdFromHeader(response),
              accountLabel: decodeHeaderValue(
                response.headers.get("x-openbot-account-label"),
              ),
            })
            .catch(() => undefined);
        }
      }

      return {
        vectors: output,
        provider: chosen.provider,
        model: chosen.model,
      };
    },
  };
}

export type KnowledgeEmbeddings = ReturnType<typeof createKnowledgeEmbeddings>;
