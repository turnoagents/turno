import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import {
  type BillingPlan,
  type BillingProvider,
  suggestPlan,
} from "./provider";

const PLANS: readonly BillingPlan[] = ["personal", "team"];

/** The onboarding's plan suggestion, the embedded Stripe checkout and the webhook. */
export function createBillingRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  deps: {
    provider: BillingProvider;
    modeFor: (userId: string) => Promise<"solo" | "company">;
    appUrl: string;
    /** The publishable key the browser mounts Stripe with; never the secret. */
    publishableKey?: string;
    /** Whether this address came through the waitlist, for BETA20. */
    fromWaitlist?: (email: string) => Promise<boolean>;
  },
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  /*
   * Stripe reaches this route without a session; the signature is its authentication. Registered
   * before the `requireUser` middleware below, which therefore never sees it.
   */
  routes.post("/webhook", async (context) => {
    if (!deps.provider.handleWebhook)
      return context.json({ error: "billing_not_configured" }, 503);
    const result = await deps.provider.handleWebhook({
      payload: await context.req.text(),
      signature: context.req.header("stripe-signature") ?? null,
    });
    return context.json(result.body, result.status as 200);
  });

  routes.use("*", requireUser);

  routes.get("/config", async (context) =>
    context.json({ publishableKey: deps.publishableKey ?? null }),
  );

  routes.get("/plan-suggestion", async (context) =>
    context.json({
      plan: suggestPlan(await deps.modeFor(context.var.actor.id)),
    }),
  );

  routes.post("/checkout", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      plan?: unknown;
      locale?: unknown;
    } | null;
    if (
      typeof body?.plan !== "string" ||
      !PLANS.includes(body.plan as BillingPlan)
    )
      return context.json(
        { error: "invalid_plan", message: "Choose personal or team." },
        400,
      );
    const result = await deps.provider.checkout({
      userId: context.var.actor.id,
      plan: body.plan as BillingPlan,
      returnUrl: `${deps.appUrl.replace(/\/+$/, "")}/onboarding?billing=success`,
      locale: body.locale === "en" ? "en" : "pt-BR",
      fromWaitlist:
        (await deps.fromWaitlist?.(context.var.actor.email)) === true,
    });
    if (result.state === "not_configured")
      return context.json(
        {
          error: "billing_not_configured",
          message:
            "Checkout is not configured in this deployment yet. / O checkout ainda não está configurado nesta instalação.",
        },
        503,
      );
    if (result.state === "failed")
      return context.json(
        {
          error: "checkout_failed",
          message: "Stripe could not start the checkout. Try again.",
        },
        502,
      );
    return context.json({ clientSecret: result.clientSecret });
  });

  routes.post("/portal", async (context) => {
    const result = await deps.provider.portal({
      userId: context.var.actor.id,
      returnUrl: `${deps.appUrl.replace(/\/+$/, "")}/onboarding?billing=portal`,
    });
    if (result.state === "not_configured")
      return context.json({ error: "billing_not_configured" }, 503);
    if (result.state === "no_customer")
      return context.json({ error: "billing_customer_missing" }, 409);
    return context.json({ url: result.url });
  });

  return routes;
}
