import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type {
  RemoteDevice,
  RemoteEndpoint,
  RemoteStore,
} from "../src/remote/devices";
import { PENDING_WINDOW_MS } from "../src/remote/devices";
import {
  blockedRemotePath,
  createRemoteBridgeGate,
  requireLocalSurface,
} from "../src/remote/gate";
import { createPhoneAccessRoutes } from "../src/remote/phones";
import { createRemoteSurfaceService } from "../src/remote/service";
import {
  hostRefusal,
  markRemoteActor,
  markSurface,
  type RemoteSurfaceSettings,
  requestSurface,
  trustedRemoteActor,
  trustedRemoteDevice,
} from "../src/remote/surface";

const settings: RemoteSurfaceSettings = {
  port: 3002,
  host: "alice.pessoa.turnoagents.com",
  bind: "127.0.0.1",
};

function memoryStore(): RemoteStore {
  const endpoints = new Map<string, RemoteEndpoint>();
  const devices = new Map<string, RemoteDevice>();
  const at = () => new Date().toISOString();
  const store: RemoteStore = {
    ready: async () => undefined,
    createEndpoint: async (input) => {
      const row = {
        id: input.id,
        secretHash: input.secretHash,
        createdAt: at(),
        lastSeenAt: null,
      };
      endpoints.set(row.id, row);
      return row;
    },
    endpoint: async (id) => endpoints.get(id) ?? null,
    clearEndpoints: async () => {
      endpoints.clear();
    },
    touchEndpoint: async () => undefined,
    upsertDevice: async (input) => {
      const previous = devices.get(input.id);
      const row: RemoteDevice = {
        id: input.id,
        userId: input.userId,
        name: input.name,
        publicKeyThumbprint: input.publicKeyThumbprint,
        status: input.status ?? previous?.status ?? "pending",
        keyChanged: input.keyChanged ?? previous?.keyChanged ?? false,
        endpointId: input.endpointId ?? previous?.endpointId ?? null,
        approvedAt: input.keyChanged ? null : (previous?.approvedAt ?? null),
        lastSeenAt: previous?.lastSeenAt ?? null,
        revokedAt: input.keyChanged ? null : (previous?.revokedAt ?? null),
        lastRoute: previous?.lastRoute ?? null,
        createdAt: input.keyChanged
          ? at()
          : ((input as { createdAt?: string }).createdAt ??
            previous?.createdAt ??
            at()),
      };
      devices.set(row.id, row);
      return row;
    },
    device: async (id) => devices.get(id) ?? null,
    listDevices: async (userId) =>
      [...devices.values()].filter((device) => device.userId === userId),
    pause: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId || device.status !== "approved")
        return null;
      const row = { ...device, status: "paused" as const };
      devices.set(id, row);
      return row;
    },
    approve: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId || device.status === "revoked")
        return null;
      if (
        device.status === "pending" &&
        !device.keyChanged &&
        Date.now() - Date.parse(device.createdAt) > PENDING_WINDOW_MS
      )
        return null;
      const row = {
        ...device,
        status: "approved" as const,
        keyChanged: false,
        approvedAt: device.approvedAt ?? at(),
        revokedAt: null,
      };
      devices.set(id, row);
      return row;
    },
    revoke: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId) return null;
      const row = {
        ...device,
        status: "revoked" as const,
        revokedAt: at(),
      };
      devices.set(id, row);
      return row;
    },
    setRoute: async (id, route) => {
      const device = devices.get(id);
      if (device) devices.set(id, { ...device, lastRoute: route });
    },
    touchDevice: async () => undefined,
    close: async () => undefined,
  };
  return store;
}

async function serviceWithDevice() {
  const store = memoryStore();
  const service = createRemoteSurfaceService({
    settings,
    store,
    actorFor: async (userId) =>
      userId === "owner"
        ? {
            id: "owner",
            name: "Owner",
            email: "owner@example.com",
            role: "user",
          }
        : null,
  });
  await service.ready();
  const secret = randomBytes(32).toString("base64url");
  const endpoint = await service.registerEndpoint(
    { id: "owner" },
    { secretHash: createHash("sha256").update(secret).digest("hex") },
  );
  if (!endpoint.ok) throw new Error("endpoint");
  const registered = await service.registerDevice(
    { id: "owner" },
    {
      id: "phone-1",
      name: "iPhone",
      publicKeyThumbprint: createHash("sha256").update("thumb-1").digest("hex"),
    },
  );
  if (!registered.ok) throw new Error("device");
  return {
    service,
    store,
    endpoint: { endpointId: endpoint.value.endpointId, secret },
  };
}

function bridgeRequest(
  endpoint: { endpointId: string; secret: string },
  path = "/api/me",
  overrides: Record<string, string | null> = {},
): Request {
  const headers = new Headers({
    host: settings.host,
    "x-turno-endpoint": endpoint.endpointId,
    "x-turno-remote": endpoint.secret,
    "x-turno-person": "owner",
    "x-turno-device": "phone-1",
    cookie: "turno_session=secret",
    authorization: "Device phone-secret",
    origin: "https://app.turnoagents.com",
  });
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  return new Request(`http://127.0.0.1:3002${path}`, { headers });
}

describe("remote surface marker", () => {
  test("only this process can mark a request remote", () => {
    const local = markSurface(new Request("http://127.0.0.1:3001/"), "local");
    expect(requestSurface(local)).toBe("local");
    expect(trustedRemoteActor(local)).toBeNull();

    const forged = new Request("http://127.0.0.1:3001/", {
      headers: {
        "x-openbot-surface": "remote",
        "x-openbot-surface-proof": "guess",
      },
    });
    expect(requestSurface(forged)).toBe("local");
  });

  test("the Host rule belongs to the listener", () => {
    const remoteHost = new Request("http://127.0.0.1:3002/", {
      headers: { host: settings.host },
    });
    const loopback = new Request("http://127.0.0.1:3002/", {
      headers: { host: "127.0.0.1:3002" },
    });
    expect(hostRefusal(remoteHost, "remote", settings)).toBeNull();
    expect(hostRefusal(loopback, "remote", settings)).not.toBeNull();
    expect(hostRefusal(remoteHost, "local", settings)).not.toBeNull();
  });

  test("the agent and admin doors do not exist remotely", () => {
    expect(blockedRemotePath("/api/mcp")).toBe(true);
    expect(blockedRemotePath("/api/admin/settings")).toBe(true);
    expect(blockedRemotePath("/internal/computer")).toBe(true);
    expect(blockedRemotePath("/api/me")).toBe(false);
  });
});

describe("bridge identity", () => {
  test("a valid bridge request becomes an actor this process signed", async () => {
    const { service, endpoint } = await serviceWithDevice();
    await service.approve({ id: "owner" }, "phone-1");
    const gated = await createRemoteBridgeGate(service)(
      bridgeRequest(endpoint),
    );
    if (gated instanceof Response) throw new Error("gate refused");
    expect(gated.actor.id).toBe("owner");
    expect(gated.deviceId).toBe("phone-1");
    expect(requestSurface(gated.request)).toBe("remote");
    expect(trustedRemoteActor(gated.request)?.id).toBe("owner");
    expect(trustedRemoteDevice(gated.request)).toBe("phone-1");
    expect(gated.request.headers.get("cookie")).toBeNull();
    expect(gated.request.headers.get("authorization")).toBeNull();
    expect(gated.request.headers.get("x-turno-person")).toBeNull();
  });

  test("without the bridge secret nothing becomes local", async () => {
    const { service, endpoint } = await serviceWithDevice();
    const refused = await createRemoteBridgeGate(service)(
      bridgeRequest(endpoint, "/api/me", { "x-turno-remote": null }),
    );
    expect(refused).toBeInstanceOf(Response);
    expect((refused as Response).status).toBe(401);
  });

  test("an expired pending request is not approved by id", async () => {
    const { service, store } = await serviceWithDevice();
    const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const fresh = new Date(Date.now() - 9 * 60 * 1000).toISOString();
    await store.upsertDevice({
      id: "phone-old",
      userId: "owner",
      name: "Old",
      publicKeyThumbprint: "t-old",
      createdAt: old,
    } as never);
    await store.upsertDevice({
      id: "phone-fresh",
      userId: "owner",
      name: "Fresh",
      publicKeyThumbprint: "t-fresh",
      createdAt: fresh,
    } as never);

    const expired = await service.approve({ id: "owner" }, "phone-old");
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.status).toBe(404);
    expect((await store.device("phone-old"))?.status).toBe("pending");

    const approved = await service.approve({ id: "owner" }, "phone-fresh");
    expect(approved.ok).toBe(true);
  });

  test("a pending or revoked device is refused on every request", async () => {
    const { service, store, endpoint } = await serviceWithDevice();
    const gate = createRemoteBridgeGate(service);
    const pending = await gate(bridgeRequest(endpoint));
    expect(pending).toBeInstanceOf(Response);
    expect((pending as Response).status).toBe(401);

    await service.approve({ id: "owner" }, "phone-1");
    const approved = await gate(bridgeRequest(endpoint));
    expect(approved).not.toBeInstanceOf(Response);
    // The bridge's route header is recorded; a malformed one changes nothing.
    await gate(
      bridgeRequest(endpoint, "/api/me", { "x-turno-route": "relay" }),
    );
    expect((await store.device("phone-1"))?.lastRoute).toBe("relay");
    await gate(
      bridgeRequest(endpoint, "/api/me", { "x-turno-route": "sideways" }),
    );
    expect((await store.device("phone-1"))?.lastRoute).toBe("relay");

    await service.revoke({ id: "owner" }, "phone-1");
    const revoked = await gate(bridgeRequest(endpoint));
    expect(revoked).toBeInstanceOf(Response);
    expect((revoked as Response).status).toBe(401);
  });

  test("the device must belong to the person the bridge names", async () => {
    const { service, endpoint } = await serviceWithDevice();
    await service.approve({ id: "owner" }, "phone-1");
    const wrong = await createRemoteBridgeGate(service)(
      bridgeRequest(endpoint, "/api/me", { "x-turno-person": "someone-else" }),
    );
    expect(wrong).toBeInstanceOf(Response);
    expect((wrong as Response).status).toBe(401);
  });

  test("a missing or stale bridge secret is refused before identity is read", async () => {
    const { service, endpoint, store } = await serviceWithDevice();
    let deviceReads = 0;
    const original = store.device;
    store.device = async (id) => {
      deviceReads++;
      return original(id);
    };
    const gate = createRemoteBridgeGate(service);
    const noSecret = await gate(
      bridgeRequest(endpoint, "/api/me", { "x-turno-remote": null }),
    );
    expect(noSecret).toBeInstanceOf(Response);
    expect((noSecret as Response).status).toBe(401);
    expect(await (noSecret as Response).text()).not.toContain(endpoint.secret);
    expect(deviceReads).toBe(0);

    // A server restart invalidates the old endpoint secret.
    await service.ready();
    const stale = await gate(bridgeRequest(endpoint));
    expect(stale).toBeInstanceOf(Response);
    expect((stale as Response).status).toBe(401);
    expect(deviceReads).toBe(0);
  });

  test("the endpoint registration never returns the secret", async () => {
    const usage = memoryStore();
    const service = createRemoteSurfaceService({
      settings,
      store: usage,
      actorFor: async (userId) =>
        userId === "owner"
          ? {
              id: "owner",
              name: "Owner",
              email: "owner@example.com",
              role: "user",
            }
          : null,
    });
    await service.ready();
    const secret = randomBytes(32).toString("base64url");
    const result = await service.registerEndpoint(
      { id: "owner" },
      { secretHash: createHash("sha256").update(secret).digest("hex") },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.value).sort()).toEqual([
      "createdAt",
      "endpointId",
    ]);
    expect(JSON.stringify(result.value)).not.toContain(secret);
  });

  test("a blocked route is 404 before any device is read", async () => {
    const { service, endpoint } = await serviceWithDevice();
    const blocked = await createRemoteBridgeGate(service)(
      bridgeRequest(endpoint, "/api/admin/settings"),
    );
    expect(blocked).toBeInstanceOf(Response);
    expect((blocked as Response).status).toBe(404);
  });
});

describe("device key pinning", () => {
  const thumbprint = (label: string) =>
    createHash("sha256").update(label).digest("hex");

  test("the same key keeps the approved status", async () => {
    const { service } = await serviceWithDevice();
    await service.approve({ id: "owner" }, "phone-1");
    const again = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("thumb-1"),
      },
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value.status).toBe("approved");
    expect(again.value.keyChanged).toBe(false);
  });

  test("a new key on an approved id goes back to pending and says so", async () => {
    const { service } = await serviceWithDevice();
    await service.approve({ id: "owner" }, "phone-1");
    const rotated = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("new-key"),
      },
    );
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.value.status).toBe("pending");
    expect(rotated.value.keyChanged).toBe(true);
    expect(rotated.value.approvedAt).toBeNull();
    expect(rotated.value.publicKeyThumbprint).toBe(thumbprint("new-key"));

    // The approval clears the flag and pins the new key.
    const approved = await service.approve({ id: "owner" }, "phone-1");
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.value.status).toBe("approved");
    expect(approved.value.keyChanged).toBe(false);
  });

  test("a missing key is a 400 and an invalid one is a 422", async () => {
    const { service } = await serviceWithDevice();
    const missing = await service.registerDevice(
      { id: "owner" },
      { id: "phone-2", name: "iPhone" },
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.status).toBe(400);
      expect(missing.code).toBe("device_key_missing");
    }

    const invalid = await service.registerDevice(
      { id: "owner" },
      { id: "phone-3", name: "iPhone", publicKeyThumbprint: "not-a-digest" },
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.status).toBe(422);
  });

  test("a revoked id stays revoked even when the key changes", async () => {
    const { service } = await serviceWithDevice();
    await service.approve({ id: "owner" }, "phone-1");
    await service.revoke({ id: "owner" }, "phone-1");
    const again = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("another-key"),
      },
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value.status).toBe("revoked");
  });
});

describe("local-only routes", () => {
  test("a remote request cannot call the device registry", async () => {
    const app = new Hono<{ Variables: AppVariables }>();
    app.post("/api/remote/devices", requireLocalSurface, (context) =>
      context.json({ ok: true }),
    );
    const remote = markSurface(
      new Request("http://127.0.0.1:3002/api/remote/devices", {
        method: "POST",
      }),
      "remote",
    );
    const answer = await app.fetch(remote);
    expect(answer.status).toBe(403);
  });
});

describe("the pending requests have a ceiling", () => {
  const thumbprint = (label: string) =>
    createHash("sha256").update(label).digest("hex");

  test("a fourth phone waits for one of the three to be answered", async () => {
    const { service } = await serviceWithDevice(); // phone-1 is pending
    for (const id of ["phone-2", "phone-3"]) {
      const registered = await service.registerDevice(
        { id: "owner" },
        { id, name: "iPhone", publicKeyThumbprint: thumbprint(id) },
      );
      expect(registered.ok).toBe(true);
    }
    const fourth = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-4",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("phone-4"),
      },
    );
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) {
      expect(fourth.status).toBe(429);
      expect(fourth.code).toBe("too_many_pending");
    }
    // Approving one request makes room for the next.
    await service.approve({ id: "owner" }, "phone-2");
    const again = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-4",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("phone-4"),
      },
    );
    expect(again.ok).toBe(true);
  });

  test("one device has one waiting key change at a time", async () => {
    const { service } = await serviceWithDevice(); // phone-1 pending with thumb-1
    // A second key while the first request waits is refused...
    const rotated = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("another-key"),
      },
    );
    expect(rotated.ok).toBe(false);
    if (!rotated.ok) {
      expect(rotated.status).toBe(429);
      expect(rotated.code).toBe("device_pending");
    }
    // ...and the same key is an idempotent retry.
    const same = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("thumb-1"),
      },
    );
    expect(same.ok).toBe(true);

    // After the approval, the first key change starts one new request; a second one waits.
    await service.approve({ id: "owner" }, "phone-1");
    const first = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("new-key"),
      },
    );
    expect(first.ok).toBe(true);
    const second = await service.registerDevice(
      { id: "owner" },
      {
        id: "phone-1",
        name: "iPhone",
        publicKeyThumbprint: thumbprint("newer-key"),
      },
    );
    expect(second.ok).toBe(false);
  });
});

describe("the phone approval is local", () => {
  function routesFor(
    service: Awaited<ReturnType<typeof serviceWithDevice>>["service"],
  ) {
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/remote/phones",
      createPhoneAccessRoutes({
        service,
        requireUser: async (context, next) => {
          context.set("actor", {
            id: "owner",
            name: "Owner",
            email: "owner@example.com",
            role: "user",
          });
          await next();
        },
      }),
    );
    return app;
  }

  test("the computer's own window approves a waiting phone", async () => {
    const { service } = await serviceWithDevice();
    const response = await routesFor(service).request(
      "/api/remote/phones/phone-1/approve",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
  });

  test("an approved phone cannot approve the next one", async () => {
    const { service } = await serviceWithDevice();
    const remote = markRemoteActor(
      new Request("http://127.0.0.1:3002/api/remote/phones/phone-1/approve", {
        method: "POST",
      }),
      {
        id: "owner",
        name: "Owner",
        email: "owner@example.com",
        role: "user",
      },
      "phone-9",
    );
    const response = await routesFor(service).request(remote);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "local_only" });
  });
});
