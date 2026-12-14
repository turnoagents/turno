import { createHmac, timingSafeEqual } from "node:crypto";
import type { BillingPlan, BillingProvider } from "./provider";
import type { BillingStore } from "./store";

/** The two lookup keys the test account owns; the code never hardcodes a price id. */
const PRICE_LOOKUP: Record<BillingPlan, string> = {
  personal: "turno_personal_monthly",
  team: "turno_team_monthly",
};
const BETA_COUPON = "BETA20";
const STRIPE_API = "https://api.stripe.com";
const SIGNATURE_TOLERANCE_SECONDS = 300;

type Json = Record<string, unknown>;

function form(
  values: Record<string, string | number | boolean | undefined>,
): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined) body.set(key, String(value));
  return body.toString();
}

function stripeRequest(
  path: string,
  input: {
    secretKey: string;
    method?: "GET" | "POST";
    query?: Record<string, string | number | boolean | undefined>;
    body?: Record<string, string | number | boolean | undefined>;
    fetch?: typeof fetch;
  },
): Promise<Json> {
  const fetchImpl = input.fetch ?? fetch;
  const url = new URL(`${STRIPE_API}${path}`);
  if (input.query)
    for (const [key, value] of Object.entries(input.query))
      if (value !== undefined) url.searchParams.set(key, String(value));
  return fetchImpl(url, {
    method: input.method ?? (input.body ? "POST" : "GET"),
    headers: {
      Authorization: `Bearer ${input.secretKey}`,
      ...(input.body
        ? { "Content-Type": "application/x-www-form-urlencoded" }
        : {}),
    },
    ...(input.body ? { body: form(input.body) } : {}),
  }).then(async (response) => {
    const body = (await response.json().catch(() => null)) as Json | null;
    if (!response.ok) {
      const error = new Error(
        typeof body?.error === "object" && body.error
          ? String(
              (body.error as Json).message ?? "Stripe refused the request.",
            )
          : "Stripe refused the request.",
      );
      error.name = "StripeRequestError";
      throw error;
    }
    return body ?? {};
  });
}

function signatureParts(value: string | null): {
  timestamp: number;
  signatures: string[];
} | null {
  if (!value) return null;
  let timestamp = 0;
  const signatures: string[] = [];
  for (const part of value.split(",")) {
    const [key, raw] = part.trim().split("=", 2);
    if (key === "t" && raw) timestamp = Number.parseInt(raw, 10);
    if (key === "v1" && raw) signatures.push(raw);
  }
  return Number.isFinite(timestamp) && signatures.length > 0
    ? { timestamp, signatures }
    : null;
}

function verifySignature(
  payload: string,
  header: string | null,
  secret: string,
): boolean {
  const parts = signatureParts(header);
  if (!parts) return false;
  if (
    Math.abs(Date.now() / 1000 - parts.timestamp) > SIGNATURE_TOLERANCE_SECONDS
  )
    return false;
  const expected = createHmac("sha256", secret)
    .update(`${parts.timestamp}.${payload}`)
    .digest("hex");
  const expectedBytes = Buffer.from(expected);
  return parts.signatures.some((candidate) => {
    const bytes = Buffer.from(candidate);
    return (
      bytes.length === expectedBytes.length &&
      timingSafeEqual(bytes, expectedBytes)
    );
  });
}

function asObject(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function planOf(value: unknown): BillingPlan {
  return value === "team" ? "team" : "personal";
}

function timeOf(value: unknown): Date | null {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value * 1000)
    : null;
}

/**
 * Stripe over plain HTTP, the same reason email uses Resend without an SDK: one form body, one
 * bearer token, no dependency that only wraps fetch.
 *
 * Checkout finds the price by `lookup_key`; it never stores or names a price id. A waitlist invite
 * gets BETA20 automatically; everybody else gets the promotion-code field. The webhook is the only
 * writer of an active plan, and its event id is inserted in the same transaction as the plan change.
 */
export function createStripeBillingProvider(options: {
  secretKey: string;
  webhookSecret?: string;
  store: BillingStore;
  fetch?: typeof fetch;
}): BillingProvider {
  const fetchImpl = options.fetch ?? fetch;
  const priceCache = new Map<BillingPlan, string>();

  async function priceFor(plan: BillingPlan): Promise<string> {
    const cached = priceCache.get(plan);
    if (cached) return cached;
    const body = await stripeRequest("/v1/prices", {
      secretKey: options.secretKey,
      query: {
        "lookup_keys[]": PRICE_LOOKUP[plan],
        active: true,
        limit: 1,
      },
      fetch: fetchImpl,
    });
    const data = Array.isArray(body.data) ? body.data : [];
    const price = asObject(data[0]);
    if (typeof price?.id !== "string")
      throw new Error(`Stripe has no active price for ${PRICE_LOOKUP[plan]}.`);
    priceCache.set(plan, price.id);
    return price.id;
  }

  return {
    status: (userId) => options.store.status(userId),

    async checkout(input) {
      const price = await priceFor(input.plan);
      const body: Record<string, string | number | boolean> = {
        mode: "subscription",
        /*
         * Stripe's embedded Checkout is `embedded_page` on the current API version. The older
         * `embedded` value is rejected by the test account's version (2026-10-28.endive).
         */
        ui_mode: "embedded_page",
        locale: input.locale,
        return_url: input.returnUrl,
        "line_items[0][price]": price,
        "line_items[0][quantity]": 1,
        client_reference_id: input.userId,
        "metadata[userId]": input.userId,
        "metadata[plan]": input.plan,
        "subscription_data[metadata][userId]": input.userId,
        "subscription_data[metadata][plan]": input.plan,
      };
      if (input.fromWaitlist) body["discounts[0][coupon]"] = BETA_COUPON;
      else body.allow_promotion_codes = true;
      try {
        const session = await stripeRequest("/v1/checkout/sessions", {
          secretKey: options.secretKey,
          body,
          fetch: fetchImpl,
        });
        return typeof session.client_secret === "string"
          ? { state: "started", clientSecret: session.client_secret }
          : { state: "failed" };
      } catch {
        return { state: "failed" };
      }
    },

    async portal(input) {
      const customer = await options.store.customerFor(input.userId);
      if (!customer) return { state: "no_customer" };
      try {
        const session = await stripeRequest("/v1/billing_portal/sessions", {
          secretKey: options.secretKey,
          body: { customer, return_url: input.returnUrl },
          fetch: fetchImpl,
        });
        return typeof session.url === "string"
          ? { state: "started", url: session.url }
          : { state: "not_configured" };
      } catch {
        return { state: "not_configured" };
      }
    },

    async handleWebhook(input) {
      if (!options.webhookSecret)
        return {
          status: 503,
          body: { error: "billing_not_configured" },
        };
      if (
        !verifySignature(input.payload, input.signature, options.webhookSecret)
      )
        return { status: 400, body: { error: "invalid_signature" } };
      let event: Json;
      try {
        const parsed = JSON.parse(input.payload);
        const object = asObject(parsed);
        if (!object) throw new Error("not an object");
        event = object;
      } catch {
        return { status: 400, body: { error: "invalid_payload" } };
      }
      const eventId = typeof event.id === "string" ? event.id : "";
      const type = typeof event.type === "string" ? event.type : "";
      if (!eventId || !type)
        return { status: 400, body: { error: "invalid_event" } };
      const data = asObject(event.data);
      const object = asObject(data?.object);
      if (!object) return { status: 400, body: { error: "invalid_event" } };

      const handled = await options.store.processEvent(
        eventId,
        type,
        async (tx) => {
          if (type === "checkout.session.completed") {
            const userId =
              typeof object.client_reference_id === "string"
                ? object.client_reference_id
                : typeof object.metadata === "object" && object.metadata
                  ? String((object.metadata as Json).userId ?? "")
                  : "";
            if (!userId) return;
            const subscriptionId =
              typeof object.subscription === "string"
                ? object.subscription
                : null;
            const customerId =
              typeof object.customer === "string" ? object.customer : null;
            await options.store.subscribeWith(tx, {
              userId,
              plan: planOf((object.metadata as Json | undefined)?.plan),
              customerId,
              subscriptionId,
              currentPeriodEnd: null,
            });
            return;
          }
          if (
            type === "customer.subscription.updated" ||
            type === "customer.subscription.deleted"
          ) {
            const subscriptionId =
              typeof object.id === "string" ? object.id : "";
            if (!subscriptionId) return;
            if (type === "customer.subscription.deleted") {
              await options.store.unsubscribe(subscriptionId);
              return;
            }
            const metadata = asObject(object.metadata);
            const userId =
              typeof metadata?.userId === "string" ? metadata.userId : "";
            const status =
              typeof object.status === "string" ? object.status : "";
            if (!userId || !["active", "trialing"].includes(status)) {
              await options.store.unsubscribe(subscriptionId);
              return;
            }
            await options.store.subscribeWith(tx, {
              userId,
              plan: planOf(metadata?.plan),
              customerId:
                typeof object.customer === "string" ? object.customer : null,
              subscriptionId,
              currentPeriodEnd: timeOf(object.current_period_end),
            });
          }
        },
      );
      return { status: 200, body: { received: true, duplicate: !handled } };
    },
  };
}
