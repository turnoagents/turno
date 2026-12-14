import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

/**
 * The models a person may pick for a built-in Bot's run. See server/src/model-catalogue.ts.
 *
 * Read from whatever serves OpenBot's model: the provider, or a gateway or router in front of it.
 * The ids are what a run sends; the labels are what the picker shows. The server has already
 * narrowed the list to the admin's allowlist, so the browser offers exactly what it is given.
 */
export type ModelOption = {
  id: string;
  label: string;
  /** Who makes it, as a brand id for its mark. Absent for a gateway alias that names no vendor. */
  vendor?: string;
  /**
   * The vendor of the account that serves it, the same id GET /providers calls `vendor` (`openai`,
   * `anthropic`, `xai`). The Providers page groups by this. Absent on a model of the installation's
   * own AI: it then belongs to the listing's own `provider`.
   */
  provider?: string;
  /** The account serving it: its id, the name its owner gave it, and how it is signed in. No secret. */
  account?: { id: string; label: string; via?: "subscription" | "key" };
  /**
   * The thinking efforts this model accepts, weakest first, from `none`, `minimal`, `low`, `medium`,
   * `high`, `xhigh` and `max`. Absent or empty for a model that takes no effort, which then shows
   * no thinking control.
   */
  efforts?: string[];
  /** The effort the model uses when none is sent, when its provider says. Absent when unknown. */
  defaultEffort?: string;
  /** A tag the provider gives a newly released model. Absent when it does not say. */
  isNew?: boolean;
  /** The provider's own heading for the model, and its position under it. */
  group?: string;
  order?: number;
  tier?: "current" | "older";
  releaseDate?: string;
  /** The speeds this model accepts, when its provider offers a speed choice. Absent otherwise. */
  speeds?: string[];
  /** The speed this model uses when none is sent. */
  defaultSpeed?: string;
  /** The model's context window in tokens, from the catalogue (models.dev). Absent: unknown. */
  contextWindow?: number;
  /**
   * The account's plan refuses this model (#379 R04): the provider's public listing includes it, the
   * plan does not. Drawn marked and disabled, never chosen. Absent means nothing refused it.
   */
  notInPlan?: boolean;
};

/**
 * Who actually serves the models: a provider's own API, an OpenAI-compatible endpoint in front of
 * one, or a ChatGPT or Claude plan. What the Providers page names.
 */
export type ModelSource =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "gateway"
  | "chatgpt"
  | "claude";

/**
 * Who decides which models people may pick. `all`: one person on their own machine, offered every
 * model the credential lists. `allowed`: a team, where an admin allows models in Admin, Providers.
 */
export type ModelExposure = "all" | "allowed";

/** One connected account as the selector's column draws it (#544). */
export type ModelAccountEntry = {
  id: string;
  label: string;
  via?: "subscription" | "key";
  /** The vendor that groups it and draws its mark (`openai`, `anthropic`, `commandcode`…). */
  provider: string;
  /** False when this account's model listing could not be read just now. */
  modelsListed: boolean;
  /** True when the pool entry is gone: the person has to connect the plan again. */
  needsReconnect?: boolean;
};

export type ModelCatalogue = {
  /** The allowlist's `provider/model` prefix. Not who serves the models; that is `source`. */
  provider: "openai" | "anthropic";
  source: ModelSource;
  exposure: ModelExposure;
  /** What a run uses when nobody picked anything. Always one of `models`. */
  default: string;
  /** Newest first. */
  models: ModelOption[];
  /** Whether there is anything to pick. False hides the picker. */
  choosable: boolean;
  /**
   * Whether a run can actually start: the installation's key, a connected account with a model, or
   * a plan that runs a whole Bot on its own CLI (#456). A list that only carries the configured
   * fallback is `usable: false`.
   */
  usable: boolean;
  /** True when models from connected accounts are in this list; false for the installation alone. */
  accountBacked?: boolean;
  /**
   * Every connected account the person may pick from (#544), models or no models. An account whose
   * provider refused `/models` for a moment is still here, with `modelsListed: false`, so the
   * selector never loses the way to choose it.
   */
  accounts?: ModelAccountEntry[];
  /** The provider account this deployment uses, when the server exposes it. */
  account?: string;
};

/**
 * Every model the provider or gateway lists, before the admin's allowlist narrows it. What an admin
 * picks the allowlist from. `listed` is false when the listing could not be read.
 */
export type AvailableModels = {
  provider: "openai" | "anthropic";
  source: ModelSource;
  exposure: ModelExposure;
  default: string;
  /** The provider the default belongs to. Absent: the listing's own `provider`. */
  defaultProvider?: string;
  /** Newest first. Always holds the default. */
  models: ModelOption[];
  listed: boolean;
  /** True when the list comes from the company's accounts, false when from the installation's AI. */
  accountBacked?: boolean;
};

/**
 * One person's pick for one conversation, as the server holds it. A null model is the default
 * model; a null effort is the model's own default, so none is sent.
 */
export type ConversationModel = {
  model: string | null;
  effort: string | null;
  /**
   * Whose credential serves the pick, when two accounts serve the same model: the account the model
   * was listed under (`SCRUM` 15/11, #104). Absent for the default and for a model one account
   * serves, which is the usual case.
   */
  accountId?: string | null;
};

export const modelKeys = {
  all: ["models"] as const,
  catalogue: ["models", "catalogue"] as const,
  available: ["models", "available"] as const,
  conversation: (channelId: string) =>
    ["models", "conversation", channelId] as const,
};

export function modelCatalogueQueryOptions() {
  return queryOptions({
    queryKey: modelKeys.catalogue,
    queryFn: async (): Promise<ModelCatalogue> =>
      (
        await client("/api/models", { fallback: "Couldn't load models" })
      ).json(),
    // The server keeps the provider's listing for ten minutes; asking more often learns nothing.
    staleTime: 5 * 60_000,
    // Except while nothing can run: a listing that timed out as Turno opened is back in seconds.
    refetchInterval: (query) =>
      query.state.data?.usable === false ? 10_000 : false,
  });
}

/** Admin only: the whole listing, for choosing the model allowlist. */
export function availableModelsQueryOptions() {
  return queryOptions({
    queryKey: modelKeys.available,
    queryFn: async (): Promise<AvailableModels> =>
      (
        await client("/api/models/available", {
          fallback: "Couldn't load the models",
        })
      ).json(),
    staleTime: 5 * 60_000,
  });
}

/**
 * The model and effort the signed-in person picked for one conversation, each null for the
 * default. Null too while an admin has picking off, or when the saved pick is no longer offered:
 * the server answers with what a run there would use.
 */
export function conversationModelQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: modelKeys.conversation(channelId),
    queryFn: async (): Promise<ConversationModel> =>
      (
        await client(`/api/channels/${encodeURIComponent(channelId)}/model`, {
          fallback: "Couldn't load this conversation's model",
        })
      ).json(),
  });
}
