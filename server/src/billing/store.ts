import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { billingEvents, billingSubscriptions } from "../db/schema";
import type { BillingPlan, BillingState } from "./provider";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Pick<Database, "insert" | "select" | "update">;

export type BillingStore = ReturnType<typeof createBillingStore>;

export function createBillingStore(database: Database) {
  async function statusOf(
    executor: Pick<Database, "select">,
    userId: string,
  ): Promise<BillingState> {
    const [row] = await executor
      .select({ status: billingSubscriptions.status })
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.userId, userId))
      .limit(1);
    return row?.status === "active" ? "active" : "none";
  }

  async function activateWith(
    executor: Executor,
    input: {
      userId: string;
      plan: BillingPlan;
      customerId: string | null;
      subscriptionId: string | null;
      currentPeriodEnd: Date | null;
    },
  ) {
    await executor
      .insert(billingSubscriptions)
      .values({
        userId: input.userId,
        plan: input.plan,
        status: "active",
        stripeCustomerId: input.customerId,
        stripeSubscriptionId: input.subscriptionId,
        currentPeriodEnd: input.currentPeriodEnd,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: billingSubscriptions.userId,
        set: {
          plan: input.plan,
          status: "active",
          stripeCustomerId: input.customerId,
          stripeSubscriptionId: input.subscriptionId,
          currentPeriodEnd: input.currentPeriodEnd,
          updatedAt: new Date(),
        },
      });
  }

  return {
    status: (userId: string) => statusOf(database, userId),

    customerFor: async (userId: string) => {
      const [row] = await database
        .select({ customerId: billingSubscriptions.stripeCustomerId })
        .from(billingSubscriptions)
        .where(eq(billingSubscriptions.userId, userId))
        .limit(1);
      return row?.customerId ?? null;
    },

    subscribe: (input: {
      userId: string;
      plan: BillingPlan;
      customerId: string | null;
      subscriptionId: string | null;
      currentPeriodEnd: Date | null;
    }) => activateWith(database, input),

    unsubscribe: async (subscriptionId: string) => {
      await database
        .update(billingSubscriptions)
        .set({ status: "inactive", updatedAt: new Date() })
        .where(eq(billingSubscriptions.stripeSubscriptionId, subscriptionId));
    },

    /**
     * Runs one Stripe event once. The event row and the plan change commit together; a duplicate
     * event returns false without touching the subscription.
     */
    processEvent: async (
      eventId: string,
      type: string,
      work: (tx: Transaction) => Promise<void>,
    ): Promise<boolean> =>
      database.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(billingEvents)
          .values({ id: eventId, type })
          .onConflictDoNothing({ target: billingEvents.id })
          .returning({ id: billingEvents.id });
        if (!inserted) return false;
        await work(tx);
        return true;
      }),

    subscribeWith: activateWith,
    statusWith: statusOf,
  };
}
