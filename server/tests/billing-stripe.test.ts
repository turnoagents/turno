import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import type { BillingStore } from "../src/billing/store";
import { createStripeBillingProvider } from "../src/billing/stripe";

type Call = { url: string; body: URLSearchParams | null };

function fakeStore(input: {
  customer?: string | null;
  duplicate?: boolean;
  subscribed?: unknown[];
  unsubscribed?: string[];
}) {
  return {
    status: async () => "none" as const,
    customerFor: async () => input.customer ?? null,
    subscribeWith: async (_tx: unknown, value: unknown) => {
      input.subscribed?.push(value);
    },
    unsubscribe: async (subscriptionId: string) => {
      input.unsubscribed?.push(subscriptionId);
    },
    processEvent: async (
      _eventId: string,
      _type: string,
      work: (tx: never) => Promise<void>,
    ) => {
      if (input.duplicate) return false;
      await work({} as never);
      return true;
    },
  } as unknown as BillingStore;
}

function stripeFetch(
  calls: Call[],
  answers: Record<string, unknown> = {},
): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    calls.push({
      url: parsed.pathname,
      body: init?.body ? new URLSearchParams(String(init.body)) : null,
    });
    return Response.json(
      answers[parsed.pathname] ??
        (parsed.pathname === "/v1/prices"
          ? { data: [{ id: "price_test" }] }
          : { client_secret: "cs_test_secret_1" }),
    );
  }) as typeof fetch;
}

function signed(payload: string, secret: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

describe("Stripe checkout", () => {
  test("finds the price by lookup key and sends the user and plan metadata", async () => {
    const calls: Call[] = [];
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      store: fakeStore({}),
      fetch: stripeFetch(calls),
    });
    const result = await provider.checkout({
      userId: "person-1",
      plan: "team",
      returnUrl: "https://app.turno.test/onboarding?billing=success",
      locale: "pt-BR",
      fromWaitlist: false,
    });
    expect(result).toEqual({
      state: "started",
      clientSecret: "cs_test_secret_1",
    });
    expect(calls[0]?.url).toBe("/v1/prices");
    expect(calls[0]?.body).toBeNull();
    expect(calls[1]?.body?.get("line_items[0][price]")).toBe("price_test");
    expect(calls[1]?.body?.get("client_reference_id")).toBe("person-1");
    expect(calls[1]?.body?.get("metadata[plan]")).toBe("team");
    expect(calls[1]?.body?.get("allow_promotion_codes")).toBe("true");
    expect(calls[1]?.body?.get("discounts[0][coupon]")).toBeNull();
    expect(calls[1]?.body?.get("ui_mode")).toBe("embedded_page");
    expect(calls[1]?.body?.get("locale")).toBe("pt-BR");
    expect(calls[1]?.body?.get("return_url")).toBe(
      "https://app.turno.test/onboarding?billing=success",
    );
    expect(calls[1]?.body?.get("success_url")).toBeNull();
  });

  test("applies BETA20 automatically to a waitlist address and leaves the coupon field out", async () => {
    const calls: Call[] = [];
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      store: fakeStore({}),
      fetch: stripeFetch(calls),
    });
    await provider.checkout({
      userId: "person-1",
      plan: "personal",
      returnUrl: "https://app.turno.test/ok",
      locale: "en",
      fromWaitlist: true,
    });
    expect(calls[1]?.body?.get("discounts[0][coupon]")).toBe("BETA20");
    expect(calls[1]?.body?.get("allow_promotion_codes")).toBeNull();
  });

  test("opens the customer portal for a customer that exists", async () => {
    const calls: Call[] = [];
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      store: fakeStore({ customer: "cus_123" }),
      fetch: stripeFetch(calls, {
        "/v1/billing_portal/sessions": { url: "https://portal.stripe.test/1" },
      }),
    });
    expect(
      await provider.portal({
        userId: "person-1",
        returnUrl: "https://app.turno.test/",
      }),
    ).toEqual({
      state: "started",
      url: "https://portal.stripe.test/1",
    });
    expect(calls[0]?.url).toBe("/v1/billing_portal/sessions");
    expect(calls[0]?.body?.get("customer")).toBe("cus_123");
  });

  test("a missing customer asks for a checkout first", async () => {
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      store: fakeStore({ customer: null }),
      fetch: stripeFetch([]),
    });
    expect(
      await provider.portal({
        userId: "person-1",
        returnUrl: "https://app.turno.test/",
      }),
    ).toEqual({ state: "no_customer" });
  });
});

describe("Stripe webhook", () => {
  const secret = "whsec_test_318";
  const event = {
    id: "evt_1",
    type: "checkout.session.completed",
    data: {
      object: {
        client_reference_id: "person-1",
        customer: "cus_123",
        subscription: "sub_123",
        metadata: { userId: "person-1", plan: "team" },
      },
    },
  };

  test("verifies the signature and activates the plan exactly once", async () => {
    const subscribed: unknown[] = [];
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      webhookSecret: secret,
      store: fakeStore({ subscribed }),
      fetch: stripeFetch([]),
    });
    const payload = JSON.stringify(event);
    const response = await provider.handleWebhook?.({
      payload,
      signature: signed(payload, secret),
    });
    expect(response).toEqual({
      status: 200,
      body: { received: true, duplicate: false },
    });
    expect(subscribed).toEqual([
      {
        userId: "person-1",
        plan: "team",
        customerId: "cus_123",
        subscriptionId: "sub_123",
        currentPeriodEnd: null,
      },
    ]);
  });

  test("a redelivered event is a 200 and writes nothing", async () => {
    const subscribed: unknown[] = [];
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      webhookSecret: secret,
      store: fakeStore({ subscribed, duplicate: true }),
      fetch: stripeFetch([]),
    });
    const payload = JSON.stringify(event);
    const response = await provider.handleWebhook?.({
      payload,
      signature: signed(payload, secret),
    });
    expect(response).toEqual({
      status: 200,
      body: { received: true, duplicate: true },
    });
    expect(subscribed).toEqual([]);
  });

  test("a subscription deletion deactivates the same subscription", async () => {
    const unsubscribed: string[] = [];
    const deleted = {
      id: "evt_2",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_123" } },
    };
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      webhookSecret: secret,
      store: fakeStore({ unsubscribed }),
      fetch: stripeFetch([]),
    });
    const payload = JSON.stringify(deleted);
    await provider.handleWebhook?.({
      payload,
      signature: signed(payload, secret),
    });
    expect(unsubscribed).toEqual(["sub_123"]);
  });

  test("refuses a bad signature and reports a missing webhook secret", async () => {
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      webhookSecret: secret,
      store: fakeStore({}),
      fetch: stripeFetch([]),
    });
    const payload = JSON.stringify(event);
    expect(
      await provider.handleWebhook?.({
        payload,
        signature: "t=1,v1=not-the-signature",
      }),
    ).toEqual({ status: 400, body: { error: "invalid_signature" } });

    const withoutSecret = createStripeBillingProvider({
      secretKey: "sk_test_secret",
      store: fakeStore({}),
      fetch: stripeFetch([]),
    });
    expect(
      await withoutSecret.handleWebhook?.({
        payload,
        signature: signed(payload, secret),
      }),
    ).toEqual({ status: 503, body: { error: "billing_not_configured" } });
  });
});
