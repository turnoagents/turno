import { queryOptions } from "@tanstack/react-query";
import { ClientError, tryClient } from "@/lib/client";

/**
 * The paywall's server answers, kept in one place so the screen does not know Stripe from a hole in
 * the wall. A deployment without keys answers 503; the screen says so plainly and never pretends a
 * payment happened.
 */
export type BillingPlan = "personal" | "team";

export type PlanSuggestion = {
  plan: BillingPlan;
  /** The beta list's 20% for the first three months, when the server knows this person has it. */
  betaDiscount?: boolean;
};

export type BillingConfig = { publishableKey: string };

export const billingKeys = {
  all: ["billing"] as const,
  suggestion: () => [...billingKeys.all, "plan-suggestion"] as const,
  config: () => [...billingKeys.all, "config"] as const,
};

/**
 * Which plan the answers suggest, or null where this deployment has no paywall.
 *
 * Null is also the "paywall switched off" answer: the server hides the route (404) on a computer,
 * a self-hosted server, or while the flag is off. The client then skips T4b entirely.
 */
export function planSuggestionQueryOptions() {
  return queryOptions({
    queryKey: billingKeys.suggestion(),
    staleTime: 0,
    queryFn: async (): Promise<PlanSuggestion | null> => {
      const response = await tryClient("/api/billing/plan-suggestion");
      if (response.status === 404 || response.status === 403) return null;
      if (!response.ok) {
        throw new ClientError(response.status, "Couldn't load the plans.");
      }
      const body = (await response.json().catch(() => null)) as {
        plan?: unknown;
        betaDiscount?: unknown;
      } | null;
      if (body?.plan !== "personal" && body?.plan !== "team") return null;
      return {
        plan: body.plan,
        ...(body.betaDiscount === true ? { betaDiscount: true } : {}),
      };
    },
  });
}

/** The publishable key the embedded form loads Stripe with. Null where this deployment has none. */
export function billingConfigQueryOptions() {
  return queryOptions({
    queryKey: billingKeys.config(),
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<BillingConfig | null> => {
      const response = await tryClient("/api/billing/config");
      if (response.status === 404 || response.status === 403) return null;
      if (!response.ok) {
        throw new ClientError(response.status, "Couldn't load the payment.");
      }
      const body = (await response.json().catch(() => null)) as {
        publishableKey?: unknown;
      } | null;
      return typeof body?.publishableKey === "string" &&
        body.publishableKey.startsWith("pk_")
        ? { publishableKey: body.publishableKey }
        : null;
    },
  });
}

export type CheckoutResult =
  | { kind: "embedded"; clientSecret: string }
  | { kind: "redirect"; url: string }
  | { kind: "unavailable" }
  | { kind: "failed"; message: string };

/**
 * Opens a checkout for a plan.
 *
 * The embedded answer (a client secret) is what this screen draws; a plain URL is still accepted so
 * the app works against a server from before the embedded form. 503 is the deployment saying it has
 * no keys yet, which is not the person's failure.
 */
export async function startCheckout(
  plan: BillingPlan,
  locale?: "pt-BR" | "en",
): Promise<CheckoutResult> {
  const response = await tryClient("/api/billing/checkout", {
    method: "POST",
    body: { plan, ...(locale ? { locale } : {}) },
  });
  if (response.status === 503) return { kind: "unavailable" };
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string;
      error?: string;
    } | null;
    return {
      kind: "failed",
      message:
        body?.message ?? body?.error ?? "Couldn't open the payment. Try again.",
    };
  }
  const body = (await response.json().catch(() => null)) as {
    clientSecret?: unknown;
    url?: unknown;
  } | null;
  if (typeof body?.clientSecret === "string" && body.clientSecret) {
    return { kind: "embedded", clientSecret: body.clientSecret };
  }
  if (typeof body?.url === "string" && body.url.startsWith("http")) {
    return { kind: "redirect", url: body.url };
  }
  return { kind: "failed", message: "Couldn't open the payment. Try again." };
}
