import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users, verticalFollowups } from "../src/db/schema";
import { createVerticalFollowupStore } from "../src/verticals/followups";

const databaseUrl = process.env.TEST_DATABASE_URL;
const db = databaseUrl ? describe : describe.skip;

db("vertical follow-ups in PostgreSQL", () => {
  const verticalId = `vertical-${randomUUID()}`;
  const database = createDatabase(databaseUrl as string, { max: 2 });
  const store = createVerticalFollowupStore(database);

  afterAll(async () => {
    await database
      .delete(verticalFollowups)
      .where(eq(verticalFollowups.verticalId, verticalId));
    await database.$client.close();
  });

  test("the newest follow-up per lead carries the decider's name", async () => {
    const userId = randomUUID();
    await database.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      name: "Decider",
      emailVerified: true,
    });
    for (const [message, wait] of [
      ["Primeira", 0],
      ["Mais nova", 10],
    ] as const) {
      if (wait) await Bun.sleep(wait);
      await store.record({
        verticalId,
        leadId: "L-001",
        leadName: "Ana Ribeiro",
        vehicle: "Hatch compacto 2021",
        message,
        status: "approved_for_send",
        approvedBy: userId,
      });
    }
    await store.record({
      verticalId,
      leadId: "L-002",
      leadName: "Bruno Carvalho",
      vehicle: "SUV compacto 2022",
      message: "Sem decisor",
      status: "approved_for_send",
      approvedBy: null,
    });

    const newest = await store.lastFor(verticalId, ["L-001", "L-002"]);
    expect(newest.get("L-001")).toMatchObject({
      message: "Mais nova",
      approvedBy: userId,
      approvedByName: "Decider",
      status: "approved_for_send",
    });
    expect(newest.get("L-002")).toMatchObject({
      message: "Sem decisor",
      approvedBy: null,
      approvedByName: null,
    });
    expect(await store.list(verticalId)).toHaveLength(3);
  });
});
