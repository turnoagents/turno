import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { learningSignals, users } from "../src/db/schema";
import { createLearningForgetRoutes } from "../src/learning/forget-routes";
import { createLearningSignals } from "../src/learning/signals";
import { createUserPreferencesStore } from "../src/user-preferences";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * "Forget what you learned about me" (§ LEARN-LOOP, #115, fatia 1).
 *
 * The route deletes what was LEARNED and never a skill the person wrote themselves, and it can only
 * ever act on the caller's own id: there is no parameter that points it at somebody else. Both are
 * asserted here, because a route that could be aimed at another person is the worst possible bug in
 * this file.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const preferences = createUserPreferencesStore(database);
const learning = createLearningSignals({ database, preferences });

const suite = randomUUID();
const alice = `forget-a-${suite}`;
const bob = `forget-b-${suite}`;
const people: string[] = [];

async function person(id: string): Promise<void> {
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: id });
  await preferences.patch(id, { learningSignalsOptIn: true });
  people.push(id);
}

const signal = (owner: string) => ({
  ownerUserId: owner,
  botId: "bot",
  threadId: `thread-${suite}`,
  runId: `run-${randomUUID()}`,
  kind: "deny" as const,
  subject: "tool:send_email",
});

afterAll(async () => {
  await database
    .delete(learningSignals)
    .where(inArray(learningSignals.ownerUserId, people));
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

function app(caller: string) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", async (c, next) => {
    c.set("actor", { id: caller, email: `${caller}@x.test`, role: "user" });
    await next();
  });
  routes.route(
    "/api/learning",
    createLearningForgetRoutes({
      requireUser: async (_c, next) => {
        await next();
        return undefined;
      },
      learning,
    }),
  );
  return routes;
}

describe("forget what you learned about me", () => {
  test("it removes the caller's evidence and says what it kept", async () => {
    await person(alice);
    await learning.record(signal(alice));
    expect((await learning.list(alice)).length).toBeGreaterThan(0);

    const response = await app(alice).request("/api/learning/me", {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      forgotten: { signals: number; proposals: number; usage: number };
      kept: string;
    };
    expect(body.forgotten.signals).toBeGreaterThan(0);
    // Skills the person wrote are theirs, not something learned about them.
    expect(body.kept).toBe("skills you wrote yourself");
    expect(await learning.list(alice)).toEqual([]);
  });

  test("it cannot be aimed at somebody else: there is no id in the path", async () => {
    await person(bob);
    await learning.record(signal(bob));
    // Alice calls it; Bob's evidence stays.
    await app(alice).request("/api/learning/me", { method: "DELETE" });
    expect((await learning.list(bob)).length).toBeGreaterThan(0);
    // And no route exists to forget a named person.
    const named = await app(alice).request(`/api/learning/${bob}`, {
      method: "DELETE",
    });
    expect(named.status).toBe(404);
    expect((await learning.list(bob)).length).toBeGreaterThan(0);
  });

  test("forgetting twice is answered honestly the second time", async () => {
    const once = await app(bob).request("/api/learning/me", {
      method: "DELETE",
    });
    const twice = await app(bob).request("/api/learning/me", {
      method: "DELETE",
    });
    expect(once.status).toBe(200);
    expect(twice.status).toBe(200);
    const body = (await twice.json()) as {
      forgotten: { signals: number };
    };
    expect(body.forgotten.signals).toBe(0);
  });
});
