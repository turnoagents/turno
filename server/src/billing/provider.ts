/** The two plans the onboarding suggests. Checkout itself belongs to #259. */
export type BillingPlan = "personal" | "team";

/** What the provider knows about a person's subscription. */
export type BillingState = "active" | "none" | "not_configured";

/**
 * The one interface the product uses to ask about a plan and to start its checkout.
 *
 * The stub is deliberate: #318 ships the paywall's shape, not Stripe. A deployment that turns the
 * paywall on before #259 has no checkout and refuses it as "not configured" instead of pretending.
 */
export type BillingProvider = {
  status: (userId: string) => Promise<BillingState>;
  checkout: (input: {
    userId: string;
    plan: BillingPlan;
    returnUrl: string;
    locale: "pt-BR" | "en";
    fromWaitlist: boolean;
  }) => Promise<
    | { state: "not_configured" }
    | { state: "started"; clientSecret: string }
    | { state: "failed" }
  >;
  portal: (input: {
    userId: string;
    returnUrl: string;
  }) => Promise<
    | { state: "not_configured" }
    | { state: "no_customer" }
    | { state: "started"; url: string }
  >;
  /** Stripe only; absent on the stub. */
  handleWebhook?: (input: {
    payload: string;
    signature: string | null;
  }) => Promise<{ status: number; body: Record<string, unknown> }>;
};

export function createStubBillingProvider(): BillingProvider {
  return {
    status: async () => "not_configured",
    checkout: async () => ({ state: "not_configured" }),
    portal: async () => ({ state: "not_configured" }),
  };
}

/** Fixed rule, never a model decision: solo -> Personal; a team -> Team. */
export function suggestPlan(mode: "solo" | "company"): BillingPlan {
  return mode === "company" ? "team" : "personal";
}
