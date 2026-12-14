import { defaultModelFor } from "@openbot/shared/model-providers";

/**
 * The providers a person may bring a key for, and how a key is checked.
 *
 * ONLY THE TWO THE RUNTIME CAN DRIVE PER RUN. `RuntimeModel.provider` is `openai` or `anthropic`;
 * Google and xAI are listed for the screen to say they exist, with `perPersonKey: false`, because a
 * key per person for them would need a provider switch the run path does not have yet. A provider
 * added to the run path is added here in the same change.
 */
export type PersonalProvider = "openai" | "anthropic";

export const PERSONAL_PROVIDERS = ["openai", "anthropic"] as const;

export type ProviderListing = {
  id: string;
  label: string;
  auth: "api_key" | "account";
  /** Whether this provider accepts a key from the person, not only from the administrator. */
  perPersonKey: boolean;
  models: { id: string; label: string }[];
};

const DETAIL: Record<
  PersonalProvider,
  {
    label: string;
    baseUrl: (environment: Record<string, string | undefined>) => string;
    headers: (key: string) => HeadersInit;
  }
> = {
  openai: {
    label: "OpenAI",
    baseUrl: (environment) =>
      (
        environment.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1"
      ).replace(/\/+$/, ""),
    headers: (key) => ({ authorization: `Bearer ${key}` }),
  },
  anthropic: {
    label: "Anthropic",
    baseUrl: (environment) =>
      (
        environment.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com/v1"
      ).replace(/\/+$/, ""),
    headers: (key) => ({
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    }),
  },
};

export type KeyTest =
  | { outcome: "ok"; models: string[] }
  | { outcome: "invalid" }
  | { outcome: "no_balance"; detail: string }
  | { outcome: "model_not_found"; models: string[] }
  | { outcome: "unreachable" };

const NO_BALANCE =
  /insufficient[_ ]quota|credit|balance|billing|payment|exceeded your current quota|spending limit|usage limit/i;

function modelIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const data = (value as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data
    .map((entry) =>
      entry && typeof entry === "object" && typeof entry.id === "string"
        ? entry.id
        : null,
    )
    .filter((id): id is string => id !== null);
}

/** Asks the provider for its own list, which is the only test that proves the key and the model. */
export async function testProviderKey(
  provider: PersonalProvider,
  apiKey: string,
  model: string,
  options: {
    environment?: Record<string, string | undefined>;
    fetch?: typeof fetch;
  } = {},
): Promise<KeyTest> {
  const environment = options.environment ?? process.env;
  const request = options.fetch ?? fetch;
  const detail = DETAIL[provider];
  let response: Response;
  try {
    response = await request(
      `${detail.baseUrl(environment)}/models?limit=1000`,
      {
        method: "GET",
        headers: { accept: "application/json", ...detail.headers(apiKey) },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch {
    return { outcome: "unreachable" };
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    return { outcome: "invalid" };
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    await response.body?.cancel().catch(() => undefined);
    if (
      response.status === 402 ||
      response.status === 429 ||
      NO_BALANCE.test(text)
    )
      return {
        outcome: "no_balance",
        detail: "Provider reported insufficient quota.",
      };
    if (response.status >= 500) return { outcome: "unreachable" };
    return { outcome: "invalid" };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { outcome: "invalid" };
  }
  const models = modelIds(body);
  if (models.length > 0 && !models.includes(model))
    return { outcome: "model_not_found", models };
  return { outcome: "ok", models };
}

/**
 * The rows the model-settings screen draws.
 *
 * The deployment's own provider contributes the models the catalogue already listed, so the person
 * sees the real line rather than a second copy. The other personal provider contributes its default
 * until the person's own key is checked, which is when its real listing arrives.
 */
export function providerListings(input: {
  perPersonKey: boolean;
  deployment: {
    provider: "openai" | "anthropic";
    models: { id: string; label: string }[];
  };
}): ProviderListing[] {
  const personal = PERSONAL_PROVIDERS.map((id) => ({
    id,
    label: DETAIL[id].label,
    auth: "api_key" as const,
    perPersonKey: input.perPersonKey,
    models:
      input.deployment.provider === id && input.deployment.models.length > 0
        ? input.deployment.models
        : [{ id: defaultModelFor(id), label: defaultModelFor(id) }],
  }));
  return [
    ...personal,
    {
      id: "google",
      label: "Google",
      auth: "api_key" as const,
      perPersonKey: false,
      models: [],
    },
    {
      id: "openai-chatgpt",
      label: "ChatGPT",
      auth: "account" as const,
      // The account flow is the administrator's for now; a person's own account is option C.
      perPersonKey: false,
      models: [],
    },
  ];
}
