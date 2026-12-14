import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createBillingStore } from "../src/billing/store";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { createProfileStore } from "../src/people/profile";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const userId = `onboarding-${randomUUID()}`;
const eventId = `evt-${randomUUID()}`;

afterAll(async () => {
  await database.delete(users).where(eq(users.id, userId));
  await database.$client.close();
});

describe("the onboarding profile and billing stores", () => {
  test("saves the guided answers and the plan, then deactivates it", async () => {
    await database.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      name: "Maya",
    });
    const profile = createProfileStore(database);
    const saved = await profile.save(userId, {
      area: "engineering",
      goals: ["projects", "technical_documents"],
      mode: "company",
    });
    expect(saved).toMatchObject({
      area: "engineering",
      goals: ["projects", "technical_documents"],
      mode: "company",
    });
    expect((await profile.read(userId)).area).toBe("engineering");

    const billing = createBillingStore(database);
    expect(await billing.status(userId)).toBe("none");
    await billing.subscribe({
      userId,
      plan: "team",
      customerId: "cus_1",
      subscriptionId: "sub_1",
      currentPeriodEnd: null,
    });
    expect(await billing.status(userId)).toBe("active");
    expect(await billing.customerFor(userId)).toBe("cus_1");

    expect(
      await billing.processEvent(
        eventId,
        "checkout.session.completed",
        async () => {
          await billing.subscribeWith(database, {
            userId,
            plan: "team",
            customerId: "cus_1",
            subscriptionId: "sub_1",
            currentPeriodEnd: null,
          });
        },
      ),
    ).toBe(true);
    expect(
      await billing.processEvent(
        eventId,
        "checkout.session.completed",
        async () => {},
      ),
    ).toBe(false);

    await billing.unsubscribe("sub_1");
    expect(await billing.status(userId)).toBe("none");
    await database.delete(users).where(eq(users.id, userId));
  });
});
