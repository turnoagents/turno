import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageSection } from "@/components/layout/page-shell";
import { BrandMark } from "@/components/marks/brand-mark";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type AccountProvider,
  brandName,
  markIdOf,
} from "@/lib/accounts/catalogue";
import { accountProvidersQueryOptions } from "@/lib/accounts/queries";
import { client } from "@/lib/client";
import {
  defaultRoute,
  fullModelName,
  groupModelsByProvider,
  providerOfModel,
} from "@/lib/models/by-provider";
import { availableModelsQueryOptions, modelKeys } from "@/lib/models/queries";

/**
 * What the page calls a provider and which mark it draws, from the company's account catalogue.
 * `provider` may be a pool id (`openai-codex`) or a vendor (`openai`); both resolve to the vendor.
 */
export function useProviderIdentity() {
  const { t } = useTranslation();
  const providers = useQuery(accountProvidersQueryOptions("company"));
  const known = providers.data ?? [];
  const find = (provider: string): AccountProvider | undefined =>
    known.find(
      (item) =>
        item.vendor === provider ||
        item.keyProvider === provider ||
        item.subscriptionProvider === provider,
    );
  const identity = (
    provider: string,
  ): { name: string; mark: string | null } => {
    const match = find(provider);
    if (match)
      return {
        name: brandName(match, t),
        mark: markIdOf(match.vendor) ?? markIdOf(provider),
      };
    const plain: Record<string, string> = {
      openai: "OpenAI",
      "openai-api": "OpenAI",
      "openai-codex": "ChatGPT",
      anthropic: "Anthropic",
      google: "Google Gemini",
      gemini: "Google Gemini",
      xai: "xAI Grok",
      "xai-oauth": "xAI Grok",
    };
    return { name: plain[provider] ?? provider, mark: markIdOf(provider) };
  };
  /** The vendor a pool belongs to, so a plan and a key of one company share a heading. */
  const vendorOf = (provider: string): string =>
    find(provider)?.vendor ??
    { "openai-api": "openai", "openai-codex": "openai", "xai-oauth": "xai" }[
      provider
    ] ??
    provider;
  return Object.assign(identity, { vendorOf });
}

/** A provider's own mark beside its name; a neutral tile where its owner publishes none. */
export function ProviderLabel({
  provider,
  className = "",
}: {
  provider: string;
  className?: string;
}) {
  const identity = useProviderIdentity()(provider);
  return (
    <span className={`inline-flex min-w-0 items-center gap-2 ${className}`}>
      {identity.mark ? (
        <BrandMark className="size-5" id={identity.mark} name={identity.name} />
      ) : (
        <span
          aria-hidden="true"
          className="size-5 shrink-0 rounded-sm border border-border bg-muted"
        />
      )}
      <span className="truncate">{identity.name}</span>
    </span>
  );
}

const SETTINGS = "/api/admin/model-settings";

/**
 * Admin, Providers: the model new Bots start on, picked from what the company's accounts serve and
 * grouped by provider. Without an account it lists the installation's own models under its one
 * provider, so the page reads the same with one account, two, or none.
 */
export function DefaultModelSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const available = useQuery(availableModelsQueryOptions());
  const listing = available.data;
  const save = useMutation({
    mutationFn: async (name: string) => {
      const model = listing?.models.find(
        (item) => fullModelName(listing, item) === name,
      );
      const route = listing && model ? defaultRoute(listing, model) : null;
      if (!route) throw new Error("not a default");
      await client(SETTINGS, { method: "PUT", body: route });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: modelKeys.all }),
  });
  const identity = useProviderIdentity();
  const groups = listing
    ? groupModelsByProvider(listing, identity.vendorOf)
    : [];
  const current = listing
    ? `${listing.defaultProvider ?? listing.provider}/${listing.default}`
    : null;
  const currentProvider = listing?.defaultProvider ?? listing?.provider ?? "";
  const currentMark = listing ? identity(currentProvider).mark : null;
  const items = groups.flatMap((group) =>
    group.models.map((model) => ({
      value: fullModelName(listing as NonNullable<typeof listing>, model),
      label: model.label,
    })),
  );
  return (
    <PageSection
      description={t(
        "The model new agents start on. People can still pick another in each conversation.",
      )}
      title={t("Default model")}
    >
      {available.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t("Couldn't load the models. Reload the page.")}
        </p>
      ) : listing ? (
        <div className="mt-4 max-w-md">
          <Select
            items={items}
            onValueChange={(value) => {
              if (value && value !== current) save.mutate(value);
            }}
            value={current}
          >
            <SelectTrigger
              aria-label={t("Default model")}
              className="h-10 w-full"
              disabled={save.isPending}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                {currentMark ? (
                  <BrandMark
                    className="size-5"
                    id={currentMark}
                    name={identity(currentProvider).name}
                  />
                ) : null}
                <SelectValue placeholder={t("Select a model")} />
              </span>
            </SelectTrigger>
            <SelectContent>
              {groups.map((group) => (
                <SelectGroup key={group.provider}>
                  <SelectLabel className="flex items-center gap-2">
                    <ProviderLabel provider={group.provider} />
                  </SelectLabel>
                  {group.models.map((model) => (
                    <SelectItem
                      disabled={defaultRoute(listing, model) === null}
                      key={`${providerOfModel(listing, model)}/${model.id}`}
                      value={fullModelName(listing, model)}
                    >
                      {model.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          {save.isError ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {t("Couldn't change the default model. Try again in a moment.")}
            </p>
          ) : null}
          <p className="mt-2 text-muted-foreground text-xs">
            {listing.accountBacked === false || groups.length === 0
              ? t(
                  "These come from the installation's AI. Add an account above to offer more.",
                )
              : groups.length === 1
                ? t("From {{provider}}.", {
                    provider: identity(groups[0]?.provider ?? "").name,
                  })
                : t("Grouped by the account that serves each model.")}
          </p>
        </div>
      ) : null}
    </PageSection>
  );
}
