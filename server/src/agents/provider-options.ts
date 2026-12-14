/**
 * Built-in Bot provider options and Anthropic prompt caching (#799).
 *
 * `@ai-sdk/anthropic` >= 3.0.47 (project uses `^3.0.49`, locked at `3.0.111`) forwards
 * `providerOptions.anthropic.cacheControl` as the top-level `cache_control` field in the
 * Anthropic Messages API request body, enabling automatic whole-request prompt caching.
 *
 * OpenAI, DeepSeek, and Gemini cache prefixes automatically on the provider side, so their
 * provider options are left completely untouched.
 */

export type ProviderOptionsRoute = {
  api: "messages" | "responses" | "chat";
  poolProvider: string;
};

export type ProviderOptionsModel = {
  provider: string;
  defaultModel?: string;
  effort?: string;
  route?: ProviderOptionsRoute;
  supportsReasoning?: boolean;
};

/** Top-level automatic prompt caching directive for `@ai-sdk/anthropic` >= 3.0.47. */
export const ANTHROPIC_AUTOMATIC_CACHE_CONTROL = {
  type: "ephemeral",
} as const;

function isActiveEffort(effort: string | undefined): boolean {
  if (!effort) return false;
  const normalized = effort.trim().toLowerCase();
  return normalized.length > 0 && normalized !== "none" && normalized !== "off";
}

function bareModelId(model: string | undefined): string {
  if (!model) return "";
  return model
    .trim()
    .replace(/^(?:openai|anthropic|google|models)\//i, "")
    .toLowerCase();
}

function supportsOpenAIResponsesReasoning(
  model: ProviderOptionsModel,
): boolean {
  if (model.supportsReasoning !== undefined) return model.supportsReasoning;
  const bare = bareModelId(model.defaultModel);
  if (!bare) return false;
  return /^(?:o[134](?:$|-)|gpt-5(?:$|[.-])|codex(?:$|-))/.test(bare);
}

function anthropicBudgetTokens(effort: string | undefined): number {
  switch (effort?.trim().toLowerCase()) {
    case "minimal":
    case "low":
      return 2048;
    case "high":
      return 16384;
    case "max":
    case "xhigh":
      return 32768;
    default:
      return 8192;
  }
}

function anthropicThinkingConfig(
  model: ProviderOptionsModel,
):
  | { type: "adaptive" }
  | { type: "enabled"; budgetTokens: number }
  | undefined {
  if (!isActiveEffort(model.effort)) return undefined;
  if (model.supportsReasoning === false) return undefined;
  const bare = bareModelId(model.defaultModel);
  if (bare) {
    if (
      /^claude-(?:opus|sonnet)-4[-.]6\b/.test(bare) ||
      /^claude-(?:opus|sonnet)-(?:4\.[6-9]|[5-9])/.test(bare)
    ) {
      return { type: "adaptive" };
    }
    if (
      /^claude-(?:3[-.]7|(?:opus|sonnet)-4(?:$|[-.](?:[0-5]|20\d\d))|haiku-4[-.]5)/.test(
        bare,
      )
    ) {
      return {
        type: "enabled",
        budgetTokens: anthropicBudgetTokens(model.effort),
      };
    }
    if (model.supportsReasoning !== true) return undefined;
  }
  if (model.supportsReasoning === true) {
    return {
      type: "enabled",
      budgetTokens: anthropicBudgetTokens(model.effort),
    };
  }
  return undefined;
}

function supportsGoogleDirectThinking(model: ProviderOptionsModel): boolean {
  if (model.supportsReasoning !== undefined) return model.supportsReasoning;
  const bare = bareModelId(model.defaultModel);
  if (!bare) return false;
  return /^gemini-(?:2\.5|[3-9])/.test(bare) || /^gemini-.*thinking/.test(bare);
}

/**
 * Whether a built-in Bot run uses the Anthropic Messages protocol:
 * - A routed account uses Anthropic iff `route.api === "messages"`.
 * - A direct API key uses Anthropic iff `model.provider === "anthropic"`.
 */
export function usesAnthropicProtocol(model: ProviderOptionsModel): boolean {
  if (model.route) return model.route.api === "messages";
  return model.provider === "anthropic";
}

/**
 * The provider-options key for a run's model. The AI SDK reads options by provider name: the
 * official SDK is `openai`, Anthropic is `anthropic`, and a compatible chat provider is the name
 * it was created with (#624). Chat Completions sends the effort as `reasoning_effort`.
 */
export function effortProviderName(model: ProviderOptionsModel): string {
  if (usesAnthropicProtocol(model)) return "anthropic";
  if (model.route?.api === "chat" && model.route.poolProvider !== "openai-api")
    return model.route.poolProvider;
  return "openai";
}

/**
 * How a built-in Bot's effort reaches the model: the AI SDK's own provider option, which the
 * Responses API sends as `reasoning.effort`, Chat Completions (any OpenAI-compatible endpoint,
 * Google's and xAI's included) as `reasoning_effort`, and Anthropic as `output_config.effort`.
 */
export function effortProviderOptions(
  model: ProviderOptionsModel,
): Record<string, Record<string, string>> | undefined {
  if (!model.effort) return undefined;
  return usesAnthropicProtocol(model)
    ? { anthropic: { effort: model.effort } }
    : { [effortProviderName(model)]: { reasoningEffort: model.effort } };
}

/**
 * The provider options for a run's model:
 * - Anthropic Messages protocol (direct Anthropic API key or `api: "messages"` route): enables
 *   automatic whole-request prompt caching (`cacheControl: { type: "ephemeral" }`) alongside any
 *   configured `effort`, and enables `thinking` (adaptive for Claude 4.6+, enabled+budgetTokens for
 *   Claude 3.7/4/4.5) only when `effort` is active and the model supports reasoning.
 * - ChatGPT Codex (`openai-codex` on `responses`): adds `store: false`, `reasoningSummary: "auto"`,
 *   and `include: ["reasoning.encrypted_content"]`.
 * - OpenAI direct API key on Responses API (`openai-api` / `provider: "openai"`): adds
 *   `reasoningSummary: "auto"` when `effort` is active and the model supports reasoning (never
 *   forcing `store: false` outside Codex; if an unverified OpenAI org rejects `reasoningSummary`
 *   with HTTP 400, the upstream error surfaces without being masked).
 * - Direct Google provider (`provider: "google"`): enables `thinkingConfig: { includeThoughts: true }`
 *   when `effort` is active and the Gemini model supports thinking.
 * - OpenAI-compatible chat providers (DeepSeek, OpenCode Go, xAI, etc.): untouched.
 */
export function runProviderOptions(
  model: ProviderOptionsModel,
): Record<string, Record<string, unknown>> | undefined {
  const effort = effortProviderOptions(model);

  if (usesAnthropicProtocol(model)) {
    const thinking = anthropicThinkingConfig(model);
    return {
      ...effort,
      anthropic: {
        ...effort?.anthropic,
        cacheControl: { ...ANTHROPIC_AUTOMATIC_CACHE_CONTROL },
        ...(thinking ? { thinking } : {}),
      },
    };
  }

  if (
    model.route?.poolProvider === "openai-codex" &&
    model.route.api === "responses"
  ) {
    return {
      ...effort,
      openai: {
        ...effort?.openai,
        store: false,
        /*
         * Without `summary: "auto"` the OpenAI Responses API sends no human-readable reasoning, only
         * the encrypted artefact, so the conversation has nothing to show. The summary is the model's
         * own account of its work, never the raw chain of thought.
         */
        reasoningSummary: "auto",
        include: ["reasoning.encrypted_content"],
      },
    };
  }

  const isOpenAIResponses =
    (model.route?.api === "responses" &&
      model.route.poolProvider !== "openai-codex") ||
    (!model.route && model.provider === "openai");

  if (
    isOpenAIResponses &&
    isActiveEffort(model.effort) &&
    supportsOpenAIResponsesReasoning(model)
  ) {
    return {
      ...effort,
      openai: {
        ...effort?.openai,
        reasoningSummary: "auto",
      },
    };
  }

  if (
    !model.route &&
    model.provider === "google" &&
    isActiveEffort(model.effort) &&
    supportsGoogleDirectThinking(model)
  ) {
    return {
      ...effort,
      google: {
        thinkingConfig: { includeThoughts: true },
      },
    };
  }

  return effort;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Extracts `cacheReadTokens` and `cacheWriteTokens` from any AI SDK v3/v6, AG-UI `TokenUsage`,
 * or raw Anthropic Messages API usage payload so `model_calls.cache_read_tokens` and
 * `model_calls.cache_write_tokens` are always populated reliably.
 */
export function extractCacheTokenCounts(usage: unknown): {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
} {
  if (!usage || typeof usage !== "object") return {};
  const entry = usage as {
    inputTokens?: { cacheRead?: unknown; cacheWrite?: unknown };
    inputTokenDetails?: {
      cacheReadTokens?: unknown;
      cacheWriteTokens?: unknown;
    };
    cachedInputTokens?: unknown;
    cacheWriteInputTokens?: unknown;
    cacheReadTokens?: unknown;
    cacheWriteTokens?: unknown;
    cache_read_input_tokens?: unknown;
    cache_creation_input_tokens?: unknown;
  };
  const cacheReadTokens =
    finiteNumber(entry.inputTokens?.cacheRead) ??
    finiteNumber(entry.inputTokenDetails?.cacheReadTokens) ??
    finiteNumber(entry.cachedInputTokens) ??
    finiteNumber(entry.cacheReadTokens) ??
    finiteNumber(entry.cache_read_input_tokens);
  const cacheWriteTokens =
    finiteNumber(entry.inputTokens?.cacheWrite) ??
    finiteNumber(entry.inputTokenDetails?.cacheWriteTokens) ??
    finiteNumber(entry.cacheWriteInputTokens) ??
    finiteNumber(entry.cacheWriteTokens) ??
    finiteNumber(entry.cache_creation_input_tokens);
  return {
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
}
