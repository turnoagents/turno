/**
 * Which API shape a pool provider speaks through the profile proxy, and which vendor its models
 * belong to on the screen.
 *
 * The proxy route is the same for every shape — `/p/<provider>/[b/<bot>/]v1/...` — and the platform
 * builds a provider's model with the SDK that speaks that shape. Keeping the table here, next to the
 * upstreams, means a provider cannot be listed by an account and then be unroutable in a run: the
 * catalogue offers exactly the providers whose shape is known, and the run resolves the same table.
 */
import type { Scope } from "./pool";

export type ProxyApi = "chat" | "responses" | "messages";

/**
 * The API shape each proxy-served provider speaks. Providers that serve more than one shape keep the
 * one a chat run uses: embeddings are never a run's model.
 */
export const PROXY_API: Readonly<Record<string, ProxyApi>> = {
  "openai-api": "chat",
  xai: "chat",
  "xai-oauth": "chat",
  openrouter: "chat",
  deepseek: "chat",
  groq: "chat",
  mistral: "chat",
  "opencode-go": "chat",
  // CommandCode's key speaks the OpenAI-compatible chat line.
  commandcode: "chat",
  "qwen-oauth": "chat",
  zai: "chat",
  "kimi-coding": "chat",
  nous: "chat",
  anthropic: "messages",
  "minimax-oauth": "messages",
  "openai-codex": "responses",
};

export function proxyApiFor(provider: string): ProxyApi | undefined {
  return PROXY_API[provider];
}

/** The account a run picked, before the proxy address is resolved (the Bot id is known later). */
export type AccountRoute = {
  accountId: string;
  poolProvider: string;
  /** Whether the account is a signed-in plan or a pasted key, for the refusal sentence. */
  via?: "subscription" | "key";
};

/** A run's model endpoint: the scope that pays, the proxy address and the shape it speaks. */
export type RunRoute = AccountRoute & {
  ownerScope: Scope;
  baseUrl: string;
  apiKey: string;
  api: ProxyApi;
};

/**
 * How a built-in Bot run resolves the picked account to a proxy route, naming the Bot so the
 * proxy's ledger attributes the call. Null means the account is not the actor's (any more) or the
 * proxy could not come up; the run must then stop with the visible proxy sentence, never fall back
 * to the installation's key.
 */
export type ResolveRunRoute = (
  account: AccountRoute,
  botId: string,
  runId: string,
) => Promise<RunRoute | null>;
