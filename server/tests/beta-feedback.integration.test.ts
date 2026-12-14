import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createFeedbackRoutes,
  createFeedbackStore,
} from "../src/beta/feedback-routes";
import { createBetaRoutes } from "../src/beta/routes";
import { createBetaStore } from "../src/beta/store";
import { createDatabase } from "../src/db/client";
import { feedback, users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const ownerA = "beta-260-owner-a";
const ownerB = "beta-260-owner-b";
const rateOwner = "beta-260-rate";
const concurrentOwner = "beta-260-concurrent";
const admin = "beta-260-admin";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe.skipIf(!configured)("beta welcome and feedback (#260)", () => {
  const database = createDatabase(testDatabaseUrl(), TEST_POOL);
  const beta = createBetaStore(database);
  const feedbackStore = createFeedbackStore(database);

  const betaApp = new Hono<{ Variables: AppVariables }>();
  betaApp.use("*", async (context, next) => {
    context.set("actor", actorFor(context.req.header("x-user")));
    await next();
  });
  betaApp.route(
    "/api/me/beta-welcome",
    createBetaRoutes({ store: beta, requireUser: async (_c, next) => next() }),
  );

  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", actorFor(context.req.header("x-user")));
    await next();
  });
  app.route(
    "/api/feedback",
    createFeedbackRoutes({
      store: feedbackStore,
      requireUser: async (_c, next) => next(),
    }),
  );

  function actorFor(id: string | undefined) {
    return {
      id: id || ownerA,
      email: `${id || ownerA}@example.test`,
      name: id || ownerA,
      role: id === admin ? ("admin" as const) : ("user" as const),
    };
  }

  const postFeedback = (body: unknown, user = ownerA) =>
    app.request("/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json", "x-user": user },
      body: JSON.stringify(body),
    });

  const cleanup = async (owner: string) => {
    await database.delete(users).where(eq(users.id, owner));
  };

  beforeAll(async () => {
    for (const owner of [ownerA, ownerB, rateOwner, concurrentOwner, admin]) {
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
    for (const owner of [ownerA, ownerB, rateOwner, admin])
      await cleanup(owner);
    await database.$client.close();
  });

  test("the beta welcome is marked once and keeps the first timestamp", async () => {
    expect(await beta.welcomeSeenAt(ownerA)).toBeNull();
    const first = await betaApp.request("/api/me/beta-welcome", {
      method: "POST",
      headers: { "x-user": ownerA },
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { betaWelcomeSeenAt: string };
    const second = await betaApp.request("/api/me/beta-welcome", {
      method: "POST",
      headers: { "x-user": ownerA },
    });
    const secondBody = (await second.json()) as { betaWelcomeSeenAt: string };
    expect(secondBody.betaWelcomeSeenAt).toBe(firstBody.betaWelcomeSeenAt);
    expect(await beta.welcomeSeenAt(ownerB)).toBeNull();
  });

  test("a person sends text feedback and an administrator reads it", async () => {
    const response = await postFeedback({
      text: "O botão de importar podia lembrar a última pasta.",
      page: "/settings/import",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      feedback: { id: string; createdAt: string };
    };
    expect(body.feedback.id).toMatch(/^[0-9a-f-]{36}$/);

    const forbidden = await app.request("/api/feedback", {
      headers: { "x-user": ownerA },
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      code: "feedback.forbidden",
    });

    const list = await app.request("/api/feedback", {
      headers: { "x-user": admin },
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      feedback: Array<{
        id: string;
        text: string;
        page: string;
        email: string;
        hasScreenshot: boolean;
      }>;
    };
    expect(listBody.feedback).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: body.feedback.id,
          text: "O botão de importar podia lembrar a última pasta.",
          page: "/settings/import",
          email: `${ownerA}@example.test`,
          hasScreenshot: false,
        }),
      ]),
    );
  });

  test("a screenshot is stored, listed as present and served only to an administrator", async () => {
    const form = new FormData();
    form.set("text", "A tela quebrou no passo 2.");
    form.set("page", "/onboarding");
    form.set(
      "screenshot",
      new File([PNG], "shot\r\nX-Test: 1.png", { type: "image/png" }),
    );
    const response = await app.request("/api/feedback", {
      method: "POST",
      headers: { "x-user": ownerA },
      body: form,
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { feedback: { id: string } };

    const list = await app.request("/api/feedback", {
      headers: { "x-user": admin },
    });
    const listBody = (await list.json()) as {
      feedback: Array<{ id: string; hasScreenshot: boolean }>;
    };
    expect(
      listBody.feedback.find((row) => row.id === body.feedback.id)
        ?.hasScreenshot,
    ).toBe(true);

    const forbidden = await app.request(
      `/api/feedback/${body.feedback.id}/screenshot`,
      { headers: { "x-user": ownerA } },
    );
    expect(forbidden.status).toBe(403);

    const screenshot = await app.request(
      `/api/feedback/${body.feedback.id}/screenshot`,
      { headers: { "x-user": admin } },
    );
    expect(screenshot.status).toBe(200);
    expect(screenshot.headers.get("content-type")).toBe("image/png");
    expect(screenshot.headers.get("x-content-type-options")).toBe("nosniff");
    expect(screenshot.headers.get("content-disposition")).toBe(
      `inline; filename="feedback-${body.feedback.id}.png"`,
    );
    expect(Buffer.from(await screenshot.arrayBuffer()).equals(PNG)).toBe(true);
  });

  test("bad text, page, screenshot type and size are refused", async () => {
    expect((await postFeedback({ text: "", page: "/" })).status).toBe(400);
    expect(
      (await postFeedback({ text: "x".repeat(4_001), page: "/" })).status,
    ).toBe(400);
    expect((await postFeedback({ text: "ok", page: "" })).status).toBe(400);

    const notAnImage = new FormData();
    notAnImage.set("text", "ok");
    notAnImage.set("page", "/");
    notAnImage.set(
      "screenshot",
      new File([Buffer.from("not an image")], "shot.png", {
        type: "image/png",
      }),
    );
    const unsupported = await app.request("/api/feedback", {
      method: "POST",
      headers: { "x-user": ownerA },
      body: notAnImage,
    });
    expect(unsupported.status).toBe(415);

    const large = new FormData();
    large.set("text", "ok");
    large.set("page", "/");
    large.set(
      "screenshot",
      new File([Buffer.alloc(6 * 1024 * 1024)], "large.png", {
        type: "image/png",
      }),
    );
    const tooLarge = await app.request("/api/feedback", {
      method: "POST",
      headers: { "x-user": ownerA },
      body: large,
    });
    expect(tooLarge.status).toBe(413);
  });

  test("the sixth submission in an hour is refused", async () => {
    for (let index = 0; index < 5; index += 1) {
      const response = await postFeedback(
        { text: `feedback ${index}`, page: "/" },
        rateOwner,
      );
      expect(response.status).toBe(201);
    }
    const sixth = await postFeedback(
      { text: "feedback 6", page: "/" },
      rateOwner,
    );
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toMatchObject({
      code: "feedback.rate_limited",
    });
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("six concurrent submissions still stop at five", async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        postFeedback(
          { text: `concurrent ${index}`, page: "/" },
          concurrentOwner,
        ),
      ),
    );
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
  });

  test("the cursor breaks a tie by id when two rows share a timestamp", async () => {
    const when = new Date("2099-01-01T00:00:00.000Z");
    const rows = await database
      .insert(feedback)
      .values([
        {
          userId: ownerB,
          text: "tie first",
          page: "/",
          createdAt: when,
        },
        {
          userId: ownerB,
          text: "tie second",
          page: "/",
          createdAt: when,
        },
      ])
      .returning({ id: feedback.id });
    const first = await feedbackStore.list({ limit: 1 });
    expect(first.feedback).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const [createdAt, id] = (first.nextCursor ?? "").split("|");
    const second = await feedbackStore.list({
      after: { createdAt: createdAt ?? "", id: id ?? "" },
      limit: 1,
    });
    expect(second.feedback).toHaveLength(1);
    expect(
      new Set([...first.feedback, ...second.feedback].map((row) => row.id))
        .size,
    ).toBe(2);
    expect(
      [...first.feedback, ...second.feedback].every(
        (row) => row.createdAt === when.toISOString(),
      ),
    ).toBe(true);
    await database.delete(feedback).where(eq(feedback.userId, ownerB));
    expect(rows).toHaveLength(2);
  });

  test("the list pages and never exposes screenshot bytes", async () => {
    const first = await app.request("/api/feedback?limit=1", {
      headers: { "x-user": admin },
    });
    const firstBody = (await first.json()) as {
      feedback: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };
    expect(firstBody.feedback).toHaveLength(1);
    expect(firstBody.nextCursor).not.toBeNull();
    expect(JSON.stringify(firstBody)).not.toContain('"screenshot":');
    const second = await app.request(
      `/api/feedback?limit=1&after=${encodeURIComponent(firstBody.nextCursor ?? "")}`,
      { headers: { "x-user": admin } },
    );
    expect(second.status).toBe(200);
    expect((await second.json()) as { feedback: unknown[] }).toMatchObject({
      feedback: expect.any(Array),
    });

    const [row] = await database
      .select({ id: feedback.id })
      .from(feedback)
      .where(eq(feedback.userId, ownerA))
      .limit(1);
    expect(row?.id).toBeTruthy();
  });
});
