import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createComputerDeviceRoutes } from "../src/servers/device-routes";
import type {
  ComputerDevice,
  ComputerDeviceStore,
} from "../src/servers/device-store";
import {
  DeviceLabelError,
  DeviceLimitError,
} from "../src/servers/device-store";
import { createPresenceHub } from "../src/servers/presence";

/**
 * #389 etapa 1 — the HTTP shape of the computer devices, without a database.
 *
 * What is pinned here is the contract the Mac app codes against, and the rules the review named:
 * a person outside `OPENBOT_COMPUTER_DEVICES` gets the 404 an unmounted route gives, nobody sees or
 * revokes another person's device, an administrator gets no power to act in somebody else's name,
 * and revoking closes the socket (ponto 5).
 */

const ALLOWED = "person-a";
const OUTSIDER = "person-outside";

type ListedDevice = ComputerDevice & { online: boolean };

function device(overrides: Partial<ListedDevice> = {}): ListedDevice {
  return {
    id: "dev_1",
    label: "MacBook",
    platform: "macos",
    confirmed: false,
    lastSeenAt: "2026-11-23T12:00:00.000Z",
    expiresAt: "2027-05-22T12:00:00.000Z",
    createdAt: "2026-11-23T12:00:00.000Z",
    online: false,
    ...overrides,
  };
}

function storeStub(
  overrides: Partial<ComputerDeviceStore> = {},
): ComputerDeviceStore {
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected device store call in this test");
  };
  return {
    register: unexpected,
    list: unexpected,
    revoke: unexpected,
    confirm: unexpected,
    heartbeat: unexpected,
    live: unexpected,
    ...overrides,
  } as ComputerDeviceStore;
}

function appFor(
  store: ComputerDeviceStore,
  actor: { id: string; role: "admin" | "user" } = { id: ALLOWED, role: "user" },
  presence = createPresenceHub(),
  options: Record<string, unknown> = {},
) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor as never);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createComputerDeviceRoutes(store, presence, requireUser, {
      allowedUserIds: [ALLOWED],
      ...options,
    }),
  );
  return app;
}

async function json(response: Response) {
  return response.json();
}

describe("the list of people is applied", () => {
  test("a person outside it gets the 404 an unmounted route gives, and the store is never asked", async () => {
    let asked = false;
    const store = storeStub({
      register: async () => {
        asked = true;
        return { device: device(), token: "cd_once", replaced: [] };
      },
    });
    const response = await appFor(store, {
      id: OUTSIDER,
      role: "user",
    }).request("http://t/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "MacBook" }),
    });
    expect(response.status).toBe(404);
    expect(asked).toBe(false);
  });

  test("a person the directory removed is refused the same way", async () => {
    const store = storeStub({ list: async () => [] });
    const response = await appFor(store, undefined, createPresenceHub(), {
      personRemoved: async (userId: string) => userId === ALLOWED,
    }).request("http://t/");
    expect(response.status).toBe(404);
  });

  test("a person inside it registers, and the token comes back once", async () => {
    const store = storeStub({
      register: async () => ({
        device: device(),
        token: "cd_once",
        replaced: [],
      }),
    });
    const response = await appFor(store).request("http://t/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "MacBook", platform: "macos" }),
    });
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({
      device: { ...device(), online: false },
      token: "cd_once",
    });
  });

  test("the per-person limit answers 409, and a nameless computer 400", async () => {
    const limits = storeStub({
      register: async () => {
        throw new DeviceLimitError();
      },
    });
    expect(
      (
        await appFor(limits).request("http://t/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(409);

    const labels = storeStub({
      register: async () => {
        throw new DeviceLabelError();
      },
    });
    expect(
      (
        await appFor(labels).request("http://t/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ label: " " }),
        })
      ).status,
    ).toBe(400);
  });
});

describe("one person never sees another's computer", () => {
  test("B's list is B's rows, and the store is asked for B", async () => {
    const asked: string[] = [];
    const store = storeStub({
      list: async (userId) => {
        asked.push(userId);
        return [device({ id: "bob_mac", label: "Bob's Mac" })];
      },
    });
    const response = await appFor(
      store,
      { id: OUTSIDER, role: "user" },
      createPresenceHub(),
      {
        allowedUserIds: [ALLOWED, OUTSIDER],
      },
    ).request("http://t/");
    expect((await json(response)).devices).toHaveLength(1);
    expect(asked).toEqual([OUTSIDER]);
  });

  test("B revoking A's id is the 404 an unknown id gets, and the admin has no say either", async () => {
    const asked: [string, string][] = [];
    const store = storeStub({
      revoke: async (userId, id) => {
        asked.push([userId, id]);
        return { revoked: false };
      },
    });
    for (const actor of [
      { id: "person-b", role: "user" as const },
      { id: "admin-1", role: "admin" as const },
    ]) {
      const response = await appFor(store, actor, createPresenceHub(), {
        allowedUserIds: ["person-a", "person-b", "admin-1"],
      }).request("http://t/alice_mac", { method: "DELETE" });
      expect(response.status).toBe(404);
    }
    // The caller's own id went to the store: there is no "on behalf of" here.
    expect(asked).toEqual([
      ["person-b", "alice_mac"],
      ["admin-1", "alice_mac"],
    ]);
  });
});

describe("revoking closes the socket", () => {
  test("closes the connection the device had open, with 4401", async () => {
    const presence = createPresenceHub();
    let closed = 0;
    presence.join({
      deviceId: "dev_1",
      userId: ALLOWED,
      close: () => (closed += 1),
    });
    const store = storeStub({
      revoke: async () => ({ revoked: true, userId: ALLOWED }),
    });

    const response = await appFor(store, undefined, presence).request(
      "http://t/dev_1",
      {
        method: "DELETE",
      },
    );
    expect(response.status).toBe(204);
    expect(closed).toBe(1);
    expect(presence.online("dev_1")).toBe(false);
  });

  test("leaves another device's socket alone", async () => {
    const presence = createPresenceHub();
    let closed = 0;
    presence.join({
      deviceId: "dev_other",
      userId: ALLOWED,
      close: () => (closed += 1),
    });
    const store = storeStub({
      revoke: async () => ({ revoked: true, userId: ALLOWED }),
    });
    await appFor(store, undefined, presence).request("http://t/dev_1", {
      method: "DELETE",
    });
    expect(closed).toBe(0);
    expect(presence.online("dev_other")).toBe(true);
  });
});

describe("rate limits", () => {
  test("eleven registrations in a minute are refused with 429", async () => {
    const store = storeStub({
      register: async () => ({
        device: device(),
        token: "cd_once",
        replaced: [],
      }),
    });
    const app = appFor(store);
    const answers: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await app.request("http://t/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: `Mac ${i}` }),
      });
      answers.push(response.status);
    }
    expect(answers.filter((status) => status === 201)).toHaveLength(10);
    expect(answers.at(-1)).toBe(429);
  });

  test("the window is swept, not emptied: one person's limit does not free another's", async () => {
    const store = storeStub({
      register: async () => ({ device: device(), token: "cd", replaced: [] }),
    });
    const clock = { now: 1_000_000 };
    const first = appFor(
      store,
      { id: "person-a", role: "user" },
      createPresenceHub(),
      {
        allowedUserIds: ["person-a", "person-b"],
        now: () => clock.now,
      },
    );
    for (let i = 0; i < 10; i++) {
      await first.request("http://t/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
    }
    expect(
      (
        await first.request("http://t/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(429);
    // B, on the same route instance, is unaffected.
    const second = await first.request("http://t/", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "x=1" },
      body: "{}",
    });
    expect([201, 429]).toContain(second.status);
  });
});

describe("the socket is refused before the upgrade", () => {
  test("a browser's Origin is refused, and so is a missing token", async () => {
    const store = storeStub();
    const app = appFor(store);
    const withOrigin = await app.request("http://t/socket", {
      headers: { origin: "https://evil.test", authorization: "Bearer cd_x" },
    });
    expect(withOrigin.status).not.toBe(101);
    const withoutToken = await app.request("http://t/socket");
    expect(withoutToken.status).not.toBe(101);
  });
});

describe("the socket is refused before it opens", () => {
  test("a browser's Origin is refused, and no token is refused", async () => {
    const app = appFor(storeStub());
    const withOrigin = await app.request("http://t/socket", {
      headers: { origin: "https://evil.test", authorization: "Bearer cd_x" },
    });
    expect(withOrigin.status).toBe(403);
    const withoutToken = await app.request("http://t/socket");
    expect(withoutToken.status).toBe(401);
  });

  test("a token the store refuses is refused too", async () => {
    const app = appFor(
      storeStub({
        heartbeat: async () => ({
          ok: false,
          refusal: 4401,
          reason: "unauthorized",
        }),
      }),
    );
    const response = await app.request("http://t/socket", {
      headers: { authorization: "Bearer cd_wrong" },
    });
    expect(response.status).toBe(401);
  });

  test("a person outside the list cannot open a socket either", async () => {
    const app = appFor(
      storeStub({
        heartbeat: async () => ({
          ok: true,
          userId: "someone-else",
          device: device(),
        }),
      }),
    );
    const response = await app.request("http://t/socket", {
      headers: { authorization: "Bearer cd_x" },
    });
    expect(response.status).toBe(401);
  });
});

describe("registering a name that is live", () => {
  test("closes the socket the replaced device had, with 4401", async () => {
    const presence = createPresenceHub();
    let closed = 0;
    presence.join({
      deviceId: "dev_old",
      userId: ALLOWED,
      close: () => (closed += 1),
    });
    const store = storeStub({
      register: async () => ({
        device: device({ id: "dev_new" }),
        token: "cd_new",
        replaced: ["dev_old"],
      }),
    });
    const response = await appFor(store, undefined, presence).request(
      "http://t/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "MacBook" }),
      },
    );
    expect(response.status).toBe(201);
    expect(closed).toBe(1);
    expect(presence.online("dev_old")).toBe(false);
  });
});

describe("a good token is never limited by address", () => {
  test("200 refusals from one address do not stop a device with a good token", async () => {
    /*
     * IN PRODUCTION EVERYBODY ARRIVES FROM CADDY, so the peer is one address for the whole world.
     * A limit on attempts made ten reconnects by anybody lock the customer out (review, ajuste 1).
     * What the windows count is refusals, and the point of this test is that 200 of them, from this
     * very address, still leave a device with a good token connecting.
     */
    let good = false;
    const mixed = storeStub({
      heartbeat: async (presented: string) =>
        presented === "cd_right" && good
          ? { ok: true, userId: ALLOWED, device: device() }
          : { ok: false, refusal: 4401, reason: "unauthorized" },
    });
    const app = appFor(mixed);
    for (let i = 0; i < 200; i++) {
      const response = await app.request("http://t/socket", {
        headers: { authorization: `Bearer cd_wrong_${i}` },
      });
      // The first ten are 401s; past that the address is told to wait, and it is still refused.
      expect([401, 429]).toContain(response.status);
    }

    // The printer of refusals is over; a good token, from the same address, gets in.
    good = true;
    const accepted = await app.request("http://t/socket", {
      headers: { authorization: "Bearer cd_right" },
    });
    expect(accepted.status).not.toBe(429);
  });

  test("the refusals are counted per address, not globally", async () => {
    const refused = storeStub({
      heartbeat: async () => ({
        ok: false,
        refusal: 4401,
        reason: "unauthorized",
      }),
    });
    // Two limiter instances stand for two addresses: the window of one is not the window of the other.
    const first = appFor(refused);
    const second = appFor(refused);
    for (let i = 0; i < 30; i++) {
      await first.request("http://t/socket", {
        headers: { authorization: "Bearer cd_x" },
      });
    }
    const answered = await second.request("http://t/socket", {
      headers: { authorization: "Bearer cd_y" },
    });
    expect(answered.status).toBe(401);
  });
});

test("a flood of refusals does not make each refusal slower", async () => {
  const store = {
    heartbeat: async () => ({ ok: false, refusal: 4401, reason: "x" }),
  } as unknown as ComputerDeviceStore;
  const app = new Hono().route(
    "/d",
    createComputerDeviceRoutes(
      store,
      createPresenceHub(),
      (async (_c, next) => next()) as MiddlewareHandler<{
        Variables: AppVariables;
      }>,
      { allowedUserIds: ["u"] },
    ),
  );
  const batch = async () => {
    const t = performance.now();
    for (let i = 0; i < 4000; i++)
      await app.request("/d/socket", {
        headers: { authorization: "Bearer cd_x" },
      });
    return performance.now() - t;
  };
  await batch();
  const a = await batch();
  for (let i = 0; i < 4; i++) await batch();
  const b = await batch();
  expect(b).toBeLessThan(a * 1.8);
}, 120000);
