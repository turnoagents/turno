import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { BillingPlan } from "../../billing/provider";
import { users } from "./core";

/** One person's paid plan, as the webhook last wrote it. The gate reads `status`. */
export const billingSubscriptions = pgTable(
  "billing_subscriptions",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    plan: text("plan").$type<BillingPlan>().notNull(),
    /** `active` is the only state the gate admits; everything else is stopped. */
    status: text("status").$type<"active" | "inactive">().notNull(),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "billing_subscriptions_plan_check",
      sql`${table.plan} IN ('personal', 'team')`,
    ),
    check(
      "billing_subscriptions_status_check",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    index("billing_subscriptions_customer_idx").on(table.stripeCustomerId),
    index("billing_subscriptions_subscription_idx").on(
      table.stripeSubscriptionId,
    ),
  ],
);

/**
 * Stripe's event ids, so a redelivery is a no-op.
 *
 * The row is written in the same transaction as the subscription change; a crash after the write
 * cannot leave the event marked as handled while the plan stayed old.
 */
export const billingEvents = pgTable("billing_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
