import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { disableRemoteForPerson } from "../src/remote/disable";
import { createPhoneAccessRoutes } from "../src/remote/phones";
import type {
  RemoteDeviceView,
  RemoteSurfaceService,
} from "../src/remote/service";
import { registerRemoteSocket, remoteSocketCount } from "../src/remote/sockets";
import { markRemoteActor } from "../src/remote/surface";

const NOW = Date.parse("2026-11-27T12:00:00Z");
const ACTOR = {
  id: "owner",
  email: "owner@example.com",
  name: "Owner",
  role: "user" as const,
};

function device(overrides: Partial<RemoteDeviceView>): RemoteDeviceView {
  return {
    id: "phone-1",
    name: "iPhone de Ana",
    system: "iOS 19",
    city: null,
    publicKeyThumbprint: "thumb-1",
    status: "approved",
    keyChanged: false,
    lastRoute: "relay",
    approvedByDeviceId: null,
    createdAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
    approvedAt: new Date(NOW - 50 * 60 * 1000).toISOString(),
    lastSeenAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
    revokedAt: null,
    ...overrides,
  };
}

function fakeService() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let rows: RemoteDeviceView[] = [
    device({
      id: "pending-1",
      name: "iPhone novo",
      system: "iOS 19",
      city: "Perto de São Paulo, SP (aproximado)",
      status: "pending",
      lastRoute: null,
      approvedAt: null,
      lastSeenAt: null,
      createdAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
    }),
    device({
      id: "expired-1",
      name: "iPhone antigo",
      status: "pending",
      lastRoute: null,
      approvedAt: null,
      lastSeenAt: null,
      createdAt: new Date(NOW - 15 * 60 * 1000).toISOString(),
    }),
    device({ id: "phone-1" }),
    device({
      id: "phone-2",
      name: "Pixel 9",
      system: "Android 16",
      status: "paused",
      lastRoute: "direct",
      lastSeenAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
    }),
  ];
  let enabled = false;
  const service = {
    list: async (actor: { id: string }) => {
      calls.push({ method: "list", args: [actor.id] });
      return rows;
    },
    expirePending: async () => 0,
    approve: async (actor: { id: string }, id: string, by?: string) => {
      calls.push({ method: "approve", args: [actor.id, id, by] });
      return { ok: true as const, value: device({ id }) };
    },
    refuse: async (actor: { id: string }, id: string) => {
      calls.push({ method: "refuse", args: [actor.id, id] });
      return { ok: true as const, value: device({ id, status: "revoked" }) };
    },
    pause: async (actor: { id: string }, id: string) => {
      calls.push({ method: "pause", args: [actor.id, id] });
      return { ok: true as const, value: device({ id, status: "paused" }) };
    },
    resume: async (actor: { id: string }, id: string) => {
      calls.push({ method: "resume", args: [actor.id, id] });
      return { ok: true as const, value: device({ id }) };
    },
    revoke: async (actor: { id: string }, id: string) => {
      calls.push({ method: "revoke", args: [actor.id, id] });
      return { ok: true as const, value: device({ id, status: "revoked" }) };
    },
    remoteAccess: async () => ({ enabled }),
    setRemoteAccess: async (_actor: { id: string }, next: boolean) => {
      calls.push({ method: "setRemoteAccess", args: [next] });
      enabled = next;
      return { enabled };
    },
  } as unknown as RemoteSurfaceService;
  return {
    service,
    calls,
    setRows: (next: RemoteDeviceView[]) => {
      rows = next;
    },
  };
}

function app(options: { service: RemoteSurfaceService }) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/api/computers/phones",
    createPhoneAccessRoutes({
      service: options.service,
      requireUser: async (context, next) => {
        context.set("actor", ACTOR);
        await next();
      },
      now: () => NOW,
    }),
  );
  return routes;
}

function remote(path: string, method = "GET"): Request {
  return markRemoteActor(
    new Request(`http://remote${path}`, {
      method,
      headers: { host: "owner.pessoa.turnoagents.com" },
    }),
    ACTOR,
    "phone-1",
  );
}

describe("the phone access screen routes", () => {
  test("the list has the shape the screen reads, with a pending request and last routes", async () => {
    const { service } = fakeService();
    const response = await app({ service }).request("/api/computers/phones");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      pending: Record<string, unknown> | null;
      devices: Array<Record<string, unknown>>;
    };
    expect(body.pending).toMatchObject({
      id: "pending-1",
      name: "iPhone novo",
      system: "iOS 19",
      city: "Perto de São Paulo, SP (aproximado)",
      expiresAt: new Date(NOW + 5 * 60 * 1000).toISOString(),
    });
    expect(body.devices).toHaveLength(2);
    expect(body.devices[0]).toMatchObject({
      id: "phone-1",
      name: "iPhone de Ana",
      system: "iOS 19",
      route: "relay",
      state: "approved",
    });
    expect(body.devices[1]).toMatchObject({
      id: "phone-2",
      route: "paused",
      state: "paused",
    });
  });

  test("a pending request that comes from a new key says so", async () => {
    const { service, setRows } = fakeService();
    setRows([
      device({
        id: "phone-rotate",
        name: "iPhone que trocou de chave",
        status: "pending",
        keyChanged: true,
        approvedAt: null,
        lastSeenAt: null,
        createdAt: new Date(NOW - 1_000).toISOString(),
      }),
    ]);
    const response = await app({ service }).request("/api/computers/phones");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      pending: Record<string, unknown> | null;
    };
    expect(body.pending).toMatchObject({
      id: "phone-rotate",
      keyChanged: true,
    });
  });

  test("an approved phone cannot approve or refuse the waiting request", async () => {
    // The approval is the new phone's second factor (28/11), so it belongs to the computer alone.
    const { service, calls } = fakeService();
    const routes = app({ service });
    for (const path of ["approve", "refuse"] as const) {
      const response = await routes.request(
        remote(`/api/computers/phones/pending-1/${path}`, "POST"),
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "local_only" });
    }
    expect(calls).toHaveLength(0);
  });

  test("a phone may not pause, resume, revoke or turn the computer's access off", async () => {
    const { service } = fakeService();
    const routes = app({ service });
    for (const [path, method] of [
      ["/api/computers/phones/phone-1/pause", "POST"],
      ["/api/computers/phones/phone-1/resume", "POST"],
      ["/api/computers/phones/phone-1", "DELETE"],
      ["/api/computers/phones/remote", "DELETE"],
      ["/api/computers/phones/remote", "POST"],
    ] as const) {
      const response = await routes.request(remote(path, method));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "local_only" });
    }
  });

  test("without 2FA the local switch turns remote access on", async () => {
    const { service, calls } = fakeService();
    const response = await app({ service }).request(
      "/api/computers/phones/remote",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true });
    expect(calls).toContainEqual({
      method: "setRemoteAccess",
      args: [true],
    });
  });

  test("turning it off needs no code and closes the open phone socket", async () => {
    const { service, calls } = fakeService();
    const closed: number[] = [];
    registerRemoteSocket("phone-1", {
      close: (code?: number) => {
        closed.push(code ?? 0);
      },
    });
    const response = await app({ service }).request(
      "/api/computers/phones/remote",
      { method: "DELETE" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false });
    expect(closed).toEqual([4403]);
    expect(remoteSocketCount("phone-1")).toBe(0);
    expect(calls).toContainEqual({
      method: "setRemoteAccess",
      args: [false],
    });
  });

  test("the emergency helper turns the switch off and closes the phone sockets", async () => {
    const { service, calls } = fakeService();
    const closed: number[] = [];
    registerRemoteSocket("phone-1", {
      close: (code?: number) => {
        closed.push(code ?? 0);
      },
    });
    const result = await disableRemoteForPerson(service, "owner");
    expect(result.closed).toBe(1);
    expect(closed).toEqual([4403]);
    expect(calls).toContainEqual({ method: "setRemoteAccess", args: [false] });
  });

  test("pause and revoke close the phone's sockets on the computer", async () => {
    const { service } = fakeService();
    const routes = app({ service });
    let paused = 0;
    registerRemoteSocket("phone-1", { close: () => paused++ });
    const pause = await routes.request("/api/computers/phones/phone-1/pause", {
      method: "POST",
    });
    expect(pause.status).toBe(200);
    expect(paused).toBe(1);

    let revoked = 0;
    registerRemoteSocket("phone-1", { close: () => revoked++ });
    const revoke = await routes.request("/api/computers/phones/phone-1", {
      method: "DELETE",
    });
    expect(revoke.status).toBe(200);
    expect(revoked).toBe(1);
  });
});
