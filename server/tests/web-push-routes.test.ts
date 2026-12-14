import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { DeliveryRefusedError } from "../src/delivery/types";
import { createWebPushRoutes } from "../src/delivery/web-push-routes";

const actor = { id: "owner-1", role: "user" };
const requireUser = async (
  context: {
    set: (key: string, value: unknown) => void;
  },
  next: () => Promise<void>,
) => {
  context.set("actor", actor as never);
  await next();
};

function fixture(publicKey: string | null = "BPublicKey") {
  const saved: unknown[] = [];
  const removed: unknown[] = [];
  const routes = createWebPushRoutes({
    publicKey,
    store: {
      registerWebSubscription: async (input: {
        ownerUserId: string;
        endpoint: string;
        p256dh: string;
        auth: string;
      }) => {
        saved.push(input);
        return { id: "subscription-1", ...input };
      },
      removeWebSubscriptionByEndpoint: async (
        owner: string,
        endpoint: string,
      ) => {
        removed.push({ owner, endpoint });
      },
    } as never,
    requireUser: requireUser as never,
  });
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/api/push", routes);
  return { app, saved, removed };
}

const json = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const body = {
  subscription: {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    expirationTime: null,
    keys: { p256dh: "p256dh-key", auth: "auth-key" },
  },
};

describe("the web push routes", () => {
  test("the key route answers only the public key", async () => {
    const response = await fixture().app.request("/api/push/web/key");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ publicKey: "BPublicKey" });
  });

  test("without a VAPID pair the key and the subscription are unavailable", async () => {
    const { app } = fixture(null);
    expect((await app.request("/api/push/web/key")).status).toBe(503);
    expect(
      (await app.request("/api/push/web/subscribe", json("POST", body))).status,
    ).toBe(503);
  });

  test("a subscription is saved for the session's owner", async () => {
    const { app, saved } = fixture();
    const response = await app.request(
      "/api/push/web/subscribe",
      json("POST", body),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "subscription-1" });
    expect(saved).toEqual([
      {
        ownerUserId: "owner-1",
        endpoint: body.subscription.endpoint,
        p256dh: body.subscription.keys.p256dh,
        auth: body.subscription.keys.auth,
      },
    ]);
  });

  test("removing is idempotent and scoped to the owner", async () => {
    const { app, removed } = fixture();
    const response = await app.request(
      "/api/push/web/subscribe",
      json("DELETE", { endpoint: body.subscription.endpoint }),
    );
    expect(response.status).toBe(204);
    expect(removed).toEqual([
      { owner: "owner-1", endpoint: body.subscription.endpoint },
    ]);
  });

  test.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://localhost/push",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1/push",
    "https://fcm.googleapis.com.evil.tld/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://user:pass@fcm.googleapis.com/fcm/send/abc",
  ])(
    "refuses a subscription endpoint that is not a push service: %s",
    async (endpoint) => {
      const { app, saved } = fixture();
      const response = await app.request(
        "/api/push/web/subscribe",
        json("POST", {
          subscription: {
            endpoint,
            keys: { p256dh: "p256dh-key", auth: "auth-key" },
          },
        }),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: "push_endpoint_not_allowed",
      });
      expect(saved).toEqual([]);
    },
  );

  test("an endpoint already held with different keys is a conflict, not a takeover", async () => {
    const taken: unknown[] = [];
    const routes = createWebPushRoutes({
      publicKey: "BPublicKey",
      store: {
        registerWebSubscription: async (input: { endpoint: string }) => {
          taken.push(input.endpoint);
          throw new DeliveryRefusedError(
            "This browser is already registered to another account.",
            "push_endpoint_taken",
          );
        },
        removeWebSubscriptionByEndpoint: async () => {},
      } as never,
      requireUser: requireUser as never,
    });
    const app = new Hono<{ Variables: AppVariables }>();
    app.route("/api/push", routes);
    const response = await app.request(
      "/api/push/web/subscribe",
      json("POST", body),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "push_endpoint_taken",
    });
    expect(taken).toEqual([body.subscription.endpoint]);
  });

  test("a body over 8 KB is refused before the parser", async () => {
    const { app, saved } = fixture();
    const response = await app.request(
      "/api/push/web/subscribe",
      json("POST", {
        subscription: {
          ...body.subscription,
          endpoint: `https://fcm.googleapis.com/${"x".repeat(9_000)}`,
        },
      }),
    );
    expect(response.status).toBe(413);
    expect(saved).toEqual([]);
  });

  test("the twenty-first subscription deletes the oldest", async () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
      id: `web-${index}`,
      ownerUserId: "owner-1",
      endpoint: `https://fcm.googleapis.com/fcm/send/${index}`,
      p256dh: `key-${index}`,
      auth: `auth-${index}`,
      createdAt: new Date(index),
      updatedAt: new Date(index),
    }));
    const removed: string[] = [];
    const routes = createWebPushRoutes({
      publicKey: "BPublicKey",
      store: {
        registerWebSubscription: async (input: {
          ownerUserId: string;
          endpoint: string;
          p256dh: string;
          auth: string;
        }) => {
          const row = {
            id: "web-new",
            ...input,
            createdAt: new Date(100),
            updatedAt: new Date(100),
          };
          rows.push(row);
          return row;
        },
        removeWebSubscriptionByEndpoint: async () => {},
        webSubscriptions: async () => rows,
        removeWebSubscription: async (_owner: string, id: string) => {
          removed.push(id);
          const index = rows.findIndex((row) => row.id === id);
          if (index >= 0) rows.splice(index, 1);
        },
      } as never,
      requireUser: requireUser as never,
    });
    const app = new Hono<{ Variables: AppVariables }>();
    app.route("/api/push", routes);
    const response = await app.request(
      "/api/push/web/subscribe",
      json("POST", body),
    );
    expect(response.status).toBe(201);
    expect(removed).toEqual(["web-0"]);
    expect(rows).toHaveLength(20);
    expect(rows.some((row) => row.id === "web-new")).toBe(true);
  });

  test("a malformed body is refused before it reaches the store", async () => {
    const { app, saved } = fixture();
    const response = await app.request(
      "/api/push/web/subscribe",
      json("POST", {
        subscription: {
          endpoint: "http://push.example.test/abc",
          keys: { p256dh: "", auth: "auth" },
        },
      }),
    );
    expect(response.status).toBe(400);
    expect(saved).toEqual([]);
  });
});
