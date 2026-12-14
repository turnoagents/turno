import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { createApp } from "../src/app";
import type { AppVariables } from "../src/auth/guards";
import { upgradeWebSocket } from "../src/channels/socket";
import type { DeploymentConfig } from "../src/config";
import { loadConfig } from "../src/config";
import { startHttpServer } from "../src/http-server";
import type {
  RemoteDevice,
  RemoteEndpoint,
  RemoteStore,
} from "../src/remote/devices";
import { createRemoteSurfaceRoutes } from "../src/remote/routes";
import { createRemoteSurfaceService } from "../src/remote/service";
import { registerRemoteSocket } from "../src/remote/sockets";
import {
  requestSurface,
  trustedRemoteActor,
  trustedRemoteDevice,
} from "../src/remote/surface";
import { testEnvironment } from "./support/environment";

const HOST = "alice.pessoa.turnoagents.com";

function environment(): Record<string, string | undefined> {
  return testEnvironment({
    GOOGLE_OAUTH_CLIENT_ID: undefined,
    GOOGLE_OAUTH_CLIENT_SECRET: undefined,
    BETTER_AUTH_SECRET: undefined,
    BETTER_AUTH_URL: undefined,
    INITIAL_ADMIN_EMAILS: undefined,
    OPENBOT_SINGLE_USER: "true",
    TRUSTED_ORIGINS: "http://localhost:3010",
    APP_PORT: "3010",
    OPENBOT_INSTALL_TOKEN: "remote-surface-install-token-0123456789",
    AGENT_TOOL_TOKEN: "remote-surface-agent-tool-token",
    WORKER_SHARED_SECRET: "remote-surface-worker-secret",
    AGENT_COMPUTER_URL: "http://127.0.0.1:4100",
    COMPUTER_TOKEN: "remote-surface-computer-token",
    ALLOW_SHARED_COMPUTER: "1",
    OPENBOT_REMOTE_SURFACE: "true",
    OPENBOT_REMOTE_SURFACE_HOST: HOST,
    OPENBOT_REMOTE_SURFACE_PORT: "0",
    OPENBOT_REMOTE_SURFACE_BIND: "127.0.0.1",
  });
}

function memoryStore(): RemoteStore {
  const endpoints = new Map<string, RemoteEndpoint>();
  const devices = new Map<string, RemoteDevice>();
  const at = () => new Date().toISOString();
  return {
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
        endpointId: previous?.endpointId ?? null,
        createdAt: input.keyChanged ? at() : (previous?.createdAt ?? at()),
        approvedAt: input.keyChanged ? null : (previous?.approvedAt ?? null),
        lastSeenAt: previous?.lastSeenAt ?? null,
        revokedAt: input.keyChanged ? null : (previous?.revokedAt ?? null),
      };
      devices.set(row.id, row);
      return row;
    },
    device: async (id) => devices.get(id) ?? null,
    listDevices: async (userId) =>
      [...devices.values()].filter((device) => device.userId === userId),
    approve: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId || device.status === "revoked")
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
    pause: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId || device.status !== "approved")
        return null;
      const row = { ...device, status: "paused" as const };
      devices.set(id, row);
      return row;
    },
    revoke: async (userId, id) => {
      const device = devices.get(id);
      if (!device || device.userId !== userId) return null;
      const row = { ...device, status: "revoked" as const, revokedAt: at() };
      devices.set(id, row);
      return row;
    },
    touchDevice: async () => undefined,
    close: async () => undefined,
  };
}

async function setup(config: DeploymentConfig) {
  const store = memoryStore();
  const service = createRemoteSurfaceService({
    settings: config.remoteSurface as NonNullable<
      DeploymentConfig["remoteSurface"]
    >,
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
  await service.approve({ id: "owner" }, "phone-1");
  return {
    service,
    endpoint: { endpointId: endpoint.value.endpointId, secret },
  };
}

function bridge(
  endpoint: { endpointId: string; secret: string },
  path = "/api/me",
  overrides: Record<string, string | null> = {},
): Headers {
  const headers = new Headers({
    host: HOST,
    "x-turno-endpoint": endpoint.endpointId,
    "x-turno-remote": endpoint.secret,
    "x-turno-person": "owner",
    "x-turno-device": "phone-1",
  });
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  void path;
  return headers;
}

const running: Array<{ stop(close?: boolean): Promise<void> }> = [];

afterEach(async () => {
  for (const server of running.splice(0)) await server.stop(true);
});

describe("the remote listener", () => {
  test("3002 is remote by construction; 3001 refuses the logical host", async () => {
    const config = loadConfig(environment());
    const { service, endpoint } = await setup(config);
    const app = {
      fetch: async (request: Request) =>
        Response.json({
          surface: requestSurface(request),
          actor: trustedRemoteActor(request),
        }),
    };
    const server = startHttpServer({
      port: 0,
      config,
      resolveRequestActor: async () => ({
        id: "dev-local-user",
        name: "dev@openbot.local",
        role: "admin",
      }),
      agentProfileStore: {} as never,
      computerGateway: undefined,
      app,
      remote: {
        settings: config.remoteSurface as NonNullable<
          DeploymentConfig["remoteSurface"]
        >,
        service,
      },
    });
    running.push(server);
    expect(server.remotePort).toBeDefined();
    const localBase = `http://127.0.0.1:${server.port}`;
    const remoteBase = `http://127.0.0.1:${server.remotePort}`;

    const local = await fetch(`${localBase}/api/me`, {
      headers: { host: `127.0.0.1:${server.port}` },
    });
    expect(local.status).toBe(200);
    expect(await local.json()).toEqual({ surface: "local", actor: null });

    const localWithRemoteHost = await fetch(`${localBase}/api/me`, {
      headers: { host: HOST },
    });
    expect(localWithRemoteHost.status).toBe(421);

    const remoteLoopback = await fetch(`${remoteBase}/api/me`, {
      headers: { host: `127.0.0.1:${server.remotePort}` },
    });
    expect(remoteLoopback.status).toBe(421);

    const remote = await fetch(`${remoteBase}/api/me`, {
      headers: bridge(endpoint),
    });
    expect(remote.status).toBe(200);
    const body = (await remote.json()) as {
      surface: string;
      actor: { id: string } | null;
    };
    expect(body.surface).toBe("remote");
    expect(body.actor?.id).toBe("owner");

    const noSecret = await fetch(`${remoteBase}/api/me`, {
      headers: bridge(endpoint, "/api/me", { "x-turno-remote": null }),
    });
    expect(noSecret.status).toBe(401);

    const blocked = await fetch(`${remoteBase}/api/admin/settings`, {
      method: "POST",
      headers: bridge(endpoint, "/api/admin/settings"),
    });
    expect(blocked.status).toBe(404);
  });
});

function openSocket(
  url: string,
  headers: Record<string, string>,
): Promise<{ opened: boolean; first?: string }> {
  return new Promise((resolve) => {
    const socket = new (
      WebSocket as unknown as {
        new (
          url: string,
          options: { headers: Record<string, string> },
        ): WebSocket;
      }
    )(url, { headers });
    const timer = setTimeout(() => resolve({ opened: false }), 2_000);
    socket.onopen = () => undefined;
    socket.onmessage = (event) => {
      clearTimeout(timer);
      socket.close();
      resolve({ opened: true, first: String(event.data) });
    };
    socket.onerror = () => {
      clearTimeout(timer);
      resolve({ opened: false });
    };
    socket.onclose = () => {
      clearTimeout(timer);
      resolve({ opened: false });
    };
  });
}

function openSocketWithClose(
  url: string,
  headers: Record<string, string>,
): Promise<{
  socket: WebSocket;
  opened: Promise<void>;
  closed: Promise<{ code: number; reason: string }>;
}> {
  const socket = new (
    WebSocket as unknown as {
      new (
        url: string,
        options: { headers: Record<string, string> },
      ): WebSocket;
    }
  )(url, { headers });
  const opened = new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("socket refused"));
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.onclose = (event) =>
      resolve({ code: event.code, reason: event.reason });
  });
  return Promise.resolve({ socket, opened, closed });
}

describe("the remote surface WebSocket", () => {
  test("an upgrade without the bridge secret is refused; a paired one opens", async () => {
    const config = loadConfig(environment());
    const { service, endpoint } = await setup(config);
    const app = new Hono();
    app.get(
      "/ws",
      upgradeWebSocket(() => ({
        onOpen(_event, ws) {
          ws.send("ok");
        },
      })),
    );
    const server = startHttpServer({
      port: 0,
      config,
      resolveRequestActor: async () => ({
        id: "dev-local-user",
        name: "dev@openbot.local",
        role: "admin",
      }),
      agentProfileStore: {} as never,
      computerGateway: undefined,
      app,
      remote: {
        settings: config.remoteSurface as NonNullable<
          DeploymentConfig["remoteSurface"]
        >,
        service,
      },
    });
    running.push(server);
    const url = `ws://127.0.0.1:${server.remotePort}/ws`;
    const refused = await openSocket(url, {
      host: HOST,
      "x-turno-person": "owner",
      "x-turno-device": "phone-1",
    });
    expect(refused.opened).toBe(false);

    const opened = await openSocket(url, {
      host: HOST,
      "x-turno-endpoint": endpoint.endpointId,
      "x-turno-remote": endpoint.secret,
      "x-turno-person": "owner",
      "x-turno-device": "phone-1",
      origin: "https://app.turnoagents.com",
    });
    expect(opened).toEqual({ opened: true, first: "ok" });
  });
});

describe("revoking a device closes its live WebSockets", () => {
  test("a socket opened through 3002 is closed in under a second", async () => {
    const config = loadConfig(environment());
    const { service, endpoint } = await setup(config);
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/remote",
      createRemoteSurfaceRoutes({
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
    app.get(
      "/ws",
      upgradeWebSocket((context) => {
        const deviceId = trustedRemoteDevice(context.req.raw);
        let unregister = () => {};
        return {
          onOpen: (_event, ws) => {
            if (deviceId) unregister = registerRemoteSocket(deviceId, ws);
          },
          onClose: () => unregister(),
        };
      }),
    );
    const server = startHttpServer({
      port: 0,
      config,
      resolveRequestActor: async () => ({
        id: "dev-local-user",
        name: "dev@openbot.local",
        role: "admin",
      }),
      agentProfileStore: {} as never,
      computerGateway: undefined,
      app,
      remote: {
        settings: config.remoteSurface as NonNullable<
          DeploymentConfig["remoteSurface"]
        >,
        service,
      },
    });
    running.push(server);
    const localBase = `http://127.0.0.1:${server.port}`;
    const remoteBase = `ws://127.0.0.1:${server.remotePort}`;
    const live = await openSocketWithClose(`${remoteBase}/ws`, {
      host: HOST,
      "x-turno-endpoint": endpoint.endpointId,
      "x-turno-remote": endpoint.secret,
      "x-turno-person": "owner",
      "x-turno-device": "phone-1",
    });
    await live.opened;

    const revoke = await fetch(
      `${localBase}/api/remote/devices/phone-1/revoke`,
      {
        method: "POST",
        headers: { host: `127.0.0.1:${server.port}` },
      },
    );
    expect(revoke.status).toBe(200);
    const closed = await Promise.race([
      live.closed,
      new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), 1_000),
      ),
    ]);
    expect(closed).not.toBe("timeout");
    if (closed !== "timeout") expect(closed.code).toBe(4403);
    live.socket.close();
  });
});

describe("the app on the remote surface", () => {
  test("a paired device is the owner, never the single-user administrator", async () => {
    const config = loadConfig(environment());
    const { service, endpoint } = await setup(config);
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = config;
    args[args.length - 1] = { service };
    const app = createApp(...args);
    const server = startHttpServer({
      port: 0,
      config,
      resolveRequestActor: async () => ({
        id: "dev-local-user",
        name: "dev@openbot.local",
        role: "admin",
      }),
      agentProfileStore: {} as never,
      computerGateway: undefined,
      app,
      remote: {
        settings: config.remoteSurface as NonNullable<
          DeploymentConfig["remoteSurface"]
        >,
        service,
      },
    });
    running.push(server);
    const localBase = `http://127.0.0.1:${server.port}`;
    const remoteBase = `http://127.0.0.1:${server.remotePort}`;

    const local = await fetch(`${localBase}/api/me`, {
      headers: {
        host: `127.0.0.1:${server.port}`,
        "x-openbot-install-token": "remote-surface-install-token-0123456789",
      },
    });
    expect(local.status).toBe(200);
    expect(((await local.json()) as { user: { id: string } }).user.id).toBe(
      "dev-local-user",
    );

    const remote = await fetch(`${remoteBase}/api/me`, {
      headers: bridge(endpoint),
    });
    expect(remote.status).toBe(200);
    const body = (await remote.json()) as {
      user: { id: string; role: string };
    };
    expect(body.user.id).toBe("owner");
    expect(body.user.role).toBe("user");

    const noSecret = await fetch(`${remoteBase}/api/me`, {
      headers: bridge(endpoint, "/api/me", { "x-turno-remote": null }),
    });
    expect(noSecret.status).toBe(401);
  });
});
