import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";
import type { ModelPrice, UsageEnvelope, UsageFx } from "./model";

export const usageKeys = {
  all: ["usage"] as const,
  mine: (month: string | undefined) => ["usage", "me", month ?? "now"] as const,
  admin: (month: string | undefined) =>
    ["usage", "admin", month ?? "now"] as const,
  prices: ["usage", "prices"] as const,
  fx: ["usage", "fx"] as const,
};

const withMonth = (path: string, month: string | undefined) =>
  month ? `${path}?month=${encodeURIComponent(month)}` : path;

/** The signed-in person's own agents. */
export function myUsageQueryOptions(month?: string) {
  return queryOptions({
    queryKey: usageKeys.mine(month),
    queryFn: async (): Promise<UsageEnvelope> =>
      (
        await client(withMonth("/api/usage/me", month), {
          fallback: "Couldn't load your usage.",
        })
      ).json(),
  });
}

/** Every agent and person. Administrators only. */
export function adminUsageQueryOptions(month?: string) {
  return queryOptions({
    queryKey: usageKeys.admin(month),
    queryFn: async (): Promise<UsageEnvelope> =>
      (
        await client(withMonth("/api/admin/usage", month), {
          fallback: "Couldn't load usage.",
        })
      ).json(),
  });
}

export function usagePricesQueryOptions() {
  return queryOptions({
    queryKey: usageKeys.prices,
    queryFn: async (): Promise<ModelPrice[]> =>
      (
        (await (
          await client("/api/admin/usage/prices", {
            fallback: "Couldn't load the prices.",
          })
        ).json()) as { prices: ModelPrice[] }
      ).prices,
  });
}

export type BudgetInput = {
  agentId: string;
  enabled: boolean;
  /** The amount in the currency typed; absent leaves the limit as it was. */
  currency?: "usd" | "brl";
  amount?: number;
  /** The per-run ceiling in dollars; absent leaves it as it was. */
  runLimitUsd?: number;
  runLimitEnabled?: boolean;
};

export function setBudgetMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: BudgetInput) => {
      const amount =
        input.amount === undefined
          ? {}
          : input.currency === "brl"
            ? { monthlyLimitBrl: input.amount }
            : { monthlyLimitUsd: input.amount };
      return client(
        `/api/admin/usage/budgets/${encodeURIComponent(input.agentId)}`,
        {
          method: "PUT",
          body: {
            enabled: input.enabled,
            ...amount,
            ...(input.runLimitUsd === undefined
              ? {}
              : { runLimitUsd: input.runLimitUsd }),
            ...(input.runLimitEnabled === undefined
              ? {}
              : { runLimitEnabled: input.runLimitEnabled }),
          },
          fallback: "Couldn't save the limit.",
        },
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usageKeys.all }),
  });
}

export type PriceInput = {
  provider: string;
  model: string;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  cacheReadPerMillionUsd?: number;
  cacheWritePerMillionUsd?: number;
};

export function setPriceMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: PriceInput) =>
      client("/api/admin/usage/prices", {
        method: "PUT",
        body: input,
        fallback: "Couldn't save the price.",
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usageKeys.all }),
  });
}

export function setFxMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (brlPerUsd: number): Promise<{ fx: UsageFx }> =>
      client("/api/admin/usage/fx", {
        method: "PUT",
        body: { brlPerUsd },
        fallback: "Couldn't save the exchange rate.",
      }).then((response) => response.json()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usageKeys.all }),
  });
}
