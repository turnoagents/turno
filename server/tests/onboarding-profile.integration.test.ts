import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { userProfiles, users } from "../src/db/schema";
import { createProfileRoutes, createProfileStore } from "../src/people/profile";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const ownerA = "profile-258-owner-a";
const ownerB = "profile-258-owner-b";

describe.skipIf(!configured)("onboarding profile fields (#258)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const store = createProfileStore(database);
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", {
      id: context.req.header("x-user") || ownerA,
      email: `${context.req.header("x-user") || ownerA}@example.test`,
      name: "Profile",
      role: "user",
    });
    await next();
  });
  app.route(
    "/api/me/profile",
    createProfileRoutes(async (_c, next) => next(), store),
  );

  const patch = (body: unknown, user = ownerA) =>
    app.request("/api/me/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-user": user },
      body: JSON.stringify(body),
    });

  const cleanup = async (owner: string) => {
    await database.delete(users).where(eq(users.id, owner));
  };

  beforeAll(async () => {
    for (const owner of [ownerA, ownerB]) {
      await cleanup(owner);
      await database
        .insert(users)
        .values({
          id: owner,
          email: `${owner}@example.test`,
          name: owner,
        })
        .onConflictDoNothing();
    }
  });

  afterAll(async () => {
    for (const owner of [ownerA, ownerB]) await cleanup(owner);
    await database.$client.close();
  });

  test("a person with no saved profile reads Solo, no areas, no origins and no picture", async () => {
    const profile = await store.read(ownerA);
    expect(profile).toMatchObject({
      mode: "solo",
      focus: [],
      photo: null,
      avatar: null,
      origins: [],
    });
  });

  test("the profile saves the mode, areas, photo, avatar and origins, and partial saves keep the rest", async () => {
    const first = await patch({
      name: "Ana",
      mode: "company",
      focus: ["development", "marketing"],
      photo: "https://example.test/ana.png",
      avatar: "ana-seed",
      origins: ["openbot", "hermes"],
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      profile: {
        name: string;
        mode: string;
        focus: string[];
        photo: string | null;
        avatar: string | null;
        origins: string[];
      };
    };
    expect(firstBody.profile).toMatchObject({
      name: "Ana",
      mode: "company",
      focus: ["development", "marketing"],
      photo: "https://example.test/ana.png",
      avatar: "ana-seed",
      origins: ["openbot", "hermes"],
    });

    const second = await patch({ focus: ["finance"] });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      profile: { mode: string; focus: string[]; origins: string[] };
    };
    expect(secondBody.profile).toMatchObject({
      mode: "company",
      focus: ["finance"],
      origins: ["openbot", "hermes"],
    });

    const [row] = await database
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerA));
    expect(row?.mode).toBe("company");
    expect(row?.focus).toEqual(["finance"]);
  });

  test("a name-only patch keeps working and marks the name as chosen", async () => {
    const response = await patch({ name: "Ana Maria" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      profile: { name: string; needsName: boolean };
    };
    expect(body.profile.name).toBe("Ana Maria");
    expect(body.profile.needsName).toBe(false);
  });

  test("null clears the photo and the avatar without touching the other fields", async () => {
    const response = await patch({ photo: null, avatar: null });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      profile: { photo: string | null; avatar: string | null; mode: string };
    };
    expect(body.profile.photo).toBeNull();
    expect(body.profile.avatar).toBeNull();
    expect(body.profile.mode).toBe("company");
  });

  test("invalid values are refused", async () => {
    for (const body of [
      {},
      { mode: "team" },
      { focus: ["development", "development"] },
      { origins: ["openbot", "openbot"] },
      { focus: ["not-an-area"] },
      { photo: "not-a-url" },
      { photo: "http://example.test/ana.png" },
      { extra: true },
      { name: "   " },
    ]) {
      const response = await patch(body);
      expect(response.status).toBe(400);
    }
  });

  test("one person's profile is not another person's", async () => {
    const other = await store.read(ownerB);
    expect(other).toMatchObject({
      mode: "solo",
      focus: [],
      origins: [],
    });
  });
});
