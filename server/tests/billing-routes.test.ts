import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { BillingProvider } from "../src/billing/provider";
import { createBillingRoutes } from "../src/billing/routes";

function appFor(
  provider: BillingProvider,
  options: { waitlist?: boolean } = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: "person-1",
      email: "maya@example.test",
      role: "user",
    });
    await next();
  });
  app.route(
    "/api/billing",
    createBillingRoutes(
      async (_context, next) => {
        await next();
      },
      {
        provider,
        modeFor: async () => "company",
        appUrl: "https://app.turno.test",
        publishableKey: "pk_test_public_318",
        fromWaitlist: async () => options.waitlist ?? false,
      },
    ),
  );
  return app;
}

function fakeProvider(
  result: Awaited<ReturnType<BillingProvider["checkout"]>>,
): BillingProvider {
  return {
    status: async () => "none",
    checkout: async () => result,
    portal: async () => ({ state: "no_customer" }),
  };
}

describe("the billing routes", () => {
  test("suggests Team for a company profile", async () => {
    const response = await appFor(fakeProvider({ state: "failed" })).request(
      "/api/billing/plan-suggestion",
    );
    expect(await response.json()).toEqual({ plan: "team" });
  });

  test("the webhook is reachable without a session; the signature is its authentication", async () => {
    let seen: { payload: string; signature: string | null } | undefined;
    const provider: BillingProvider = {
      ...fakeProvider({ state: "failed" }),
      handleWebhook: async (input) => {
        seen = input;
        return { status: 200, body: { received: true } };
      },
    };
    const response = await appFor(provider).request("/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=abc" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual({ payload: "{}", signature: "t=1,v1=abc" });
  });

  test("returns only the publishable key for the browser", async () => {
    const response = await appFor(fakeProvider({ state: "failed" })).request(
      "/api/billing/config",
    );
    expect(await response.json()).toEqual({
      publishableKey: "pk_test_public_318",
    });
  });

  test("keeps the not-configured answer when no Stripe key exists", async () => {
    const response = await appFor(
      fakeProvider({ state: "not_configured" }),
    ).request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: "personal" }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "billing_not_configured",
    });
  });

  test("a checkout returns the embedded client secret", async () => {
    const response = await appFor(
      fakeProvider({ state: "started", clientSecret: "cs_test_secret_1" }),
      { waitlist: true },
    ).request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: "team", locale: "en" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      clientSecret: "cs_test_secret_1",
    });
  });
});
