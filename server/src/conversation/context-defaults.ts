/**
 * Shared provider-level context window and output token reserve defaults.
 *
 * Single source of truth imported by both `model-catalogue.ts` and `conversation/context-fit.ts`
 * so model capability reporting and history fitting never drift apart. A value explicitly reported
 * by models.dev or a provider's own listing always wins over these fallbacks.
 */
export type ContextBudget = {
  contextWindow: number;
  maxOutputTokens: number;
};

export const CONTEXT_DEFAULTS = {
  anthropic: { contextWindow: 200_000, maxOutputTokens: 64_000 },
  anthropicOpus: { contextWindow: 400_000, maxOutputTokens: 64_000 },
  openai: { contextWindow: 128_000, maxOutputTokens: 16_384 },
  google: { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
  deepseek: { contextWindow: 128_000, maxOutputTokens: 8_192 },
  commandcode: { contextWindow: 128_000, maxOutputTokens: 32_768 },
  xai: { contextWindow: 256_000, maxOutputTokens: 16_384 },
  unknown: { contextWindow: 64_000, maxOutputTokens: 8_192 },
} as const satisfies Record<string, ContextBudget>;

/** The window for one run: the catalogue's exact value, else the provider's known default. */
export function resolveContextBudget(
  provider: string | undefined,
  model: string,
  capability?: { contextWindow?: number; maxOutputTokens?: number },
): ContextBudget {
  const p = (provider ?? "").toLowerCase();
  const m = model.toLowerCase();
  const fallback =
    p.includes("anthropic") || p.includes("claude") || m.includes("claude")
      ? m.includes("opus")
        ? CONTEXT_DEFAULTS.anthropicOpus
        : CONTEXT_DEFAULTS.anthropic
      : p.includes("google") || p.includes("gemini") || m.includes("gemini")
        ? CONTEXT_DEFAULTS.google
        : p.includes("deepseek") || m.includes("deepseek")
          ? CONTEXT_DEFAULTS.deepseek
          : p.includes("commandcode")
            ? CONTEXT_DEFAULTS.commandcode
            : p.includes("xai") || p.includes("grok") || m.includes("grok")
              ? CONTEXT_DEFAULTS.xai
              : p.includes("openai") ||
                  p.includes("gpt") ||
                  p.includes("codex") ||
                  p.includes("chatgpt") ||
                  m.includes("gpt-") ||
                  /^o\d/.test(m)
                ? CONTEXT_DEFAULTS.openai
                : CONTEXT_DEFAULTS.unknown;
  return {
    contextWindow: capability?.contextWindow ?? fallback.contextWindow,
    maxOutputTokens: capability?.maxOutputTokens ?? fallback.maxOutputTokens,
  };
}
